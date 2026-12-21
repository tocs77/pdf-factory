//! Primitives → vector PDF via printpdf.
//!
//! Emission patterns (`MM_TO_PT`, `DrawLine`/`DrawPolygon`/`SetTextMatrix`
//! op shapes, atomic save) mirror `src/io/pdf_export.rs` in OpenCADStudio.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use printpdf::{
    BuiltinFont, Color, ExtendedGraphicsState, FontId, Line, LinePoint, Mm, Op, PaintMode,
    ParsedFont, PdfDocument, PdfFontHandle, PdfPage, PdfSaveOptions, Point, Polygon, PolygonRing,
    Pt, RawImage, RawImageData, RawImageFormat, Rgb, TextItem, TextMatrix, WindingOrder,
    XObjectRotation, XObjectTransform,
};

use crate::render::{FontSrc, Prim, Rendered};

/// mm → PDF points.
const MM_TO_PT: f32 = 72.0 / 25.4;
/// Helvetica cap height ≈ 0.72 em; the em size for a given cap height is
/// `height / CAP_RATIO`.
const HELVETICA_CAP_RATIO: f32 = 0.72;

/// Page size selection.
#[derive(Debug, Clone, Copy)]
pub enum Paper {
    /// Page = drawing extents + margin; 1 drawing unit = 1 mm.
    Extents,
    /// Fixed sheet; content is scaled to fit inside the margins.
    Fixed { w_mm: f64, h_mm: f64 },
}

pub fn parse_paper(name: &str, landscape: bool) -> Result<Paper, String> {
    let dims = |w: f64, h: f64| {
        if landscape {
            Paper::Fixed { w_mm: h, h_mm: w }
        } else {
            Paper::Fixed { w_mm: w, h_mm: h }
        }
    };
    Ok(match name.to_ascii_lowercase().as_str() {
        "extents" | "fit" => Paper::Extents,
        "a5" => dims(148.0, 210.0),
        "a4" => dims(210.0, 297.0),
        "a3" => dims(297.0, 420.0),
        "a2" => dims(420.0, 594.0),
        "a1" => dims(594.0, 841.0),
        "a0" => dims(841.0, 1189.0),
        "letter" => dims(215.9, 279.4),
        "legal" => dims(215.9, 355.6),
        other => return Err(format!("unknown paper size {other:?} (use extents, a0..a5, letter, legal)")),
    })
}

/// Page geometry after fitting: size in mm, scale (page-mm per drawing-mm)
/// and offset in page-mm added to drawing coordinates.
struct Fit {
    page_w: f64,
    page_h: f64,
    scale: f64,
    ox: f64,
    oy: f64,
}

fn fit(bounds: (f64, f64, f64, f64), paper: Paper, margin_mm: f64) -> Fit {
    let (x0, y0, x1, y1) = bounds;
    match paper {
        Paper::Extents => {
            let w = ((x1 - x0) + 2.0 * margin_mm).max(1.0);
            let h = ((y1 - y0) + 2.0 * margin_mm).max(1.0);
            Fit {
                page_w: w,
                page_h: h,
                scale: 1.0,
                ox: margin_mm - x0,
                oy: margin_mm - y0,
            }
        }
        Paper::Fixed { w_mm, h_mm, .. } => {
            let inner_w = (w_mm - 2.0 * margin_mm).max(1.0);
            let inner_h = (h_mm - 2.0 * margin_mm).max(1.0);
            let scale = (inner_w / (x1 - x0)).min(inner_h / (y1 - y0)).max(1e-9);
            let ox = margin_mm + (inner_w - (x1 - x0) * scale) / 2.0 - x0 * scale;
            let oy = margin_mm + (inner_h - (y1 - y0) * scale) / 2.0 - y0 * scale;
            Fit {
                page_w: w_mm,
                page_h: h_mm,
                scale,
                ox,
                oy,
            }
        }
    }
}

// ── Fonts ───────────────────────────────────────────────────────────────────

/// Metrics of an embedded TTF, measured on the subset face.
struct TextMetrics {
    /// Font units per em.
    upem: f64,
    /// Font units of cap height ('H' bbox); falls back to 0.72 em.
    cap_units: f64,
    /// Character → horizontal advance in font units.
    advances: HashMap<char, f64>,
}

enum ResolvedFont {
    /// Base-14 Helvetica; metrics are approximated at draw time.
    Builtin,
    Embedded { id: FontId, metrics: TextMetrics },
}

impl TextMetrics {
    /// Run width in drawing units for cap height `h` and width factor `wf`.
    fn width(&self, text: &str, h: f64, wf: f64) -> f64 {
        let adv: f64 = text
            .chars()
            .map(|c| self.advances.get(&c).copied().unwrap_or(0.0))
            .sum();
        h * wf * adv / self.cap_units
    }
}

/// Key for the font cache: the font path, or a content hash for in-memory
/// fonts (stored into `font_bytes` on first sight).
fn font_key(src: &FontSrc, font_bytes: &mut HashMap<String, Vec<u8>>) -> String {
    match src {
        FontSrc::Path(p) => format!("file:{}", p.display()),
        FontSrc::Bytes(b) => {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            b.hash(&mut h);
            let key = format!("mem:{:016x}", h.finish());
            font_bytes.entry(key.clone()).or_insert_with(|| b.clone());
            key
        }
    }
}

/// Subset the TTF bytes to `chars` (+ .notdef) and register the subset with
/// the document. printpdf built without `text_layout` embeds
/// `ParsedFont::original_bytes` verbatim as the CIDFontType2 stream and
/// derives ToUnicode/widths from the maps passed to `with_glyph_data` — so
/// handing it subset bytes with subset-space maps yields a true subset embed
/// (pattern copied from `subset_family` in `src/io/pdf_export.rs`).
fn embed_ttf(
    doc: &mut PdfDocument,
    name: &str,
    bytes: &[u8],
    chars: &BTreeSet<char>,
) -> Result<(FontId, TextMetrics), String> {
    use allsorts::{binary::read::ReadScope, font_data::FontData, tables::FontTableProvider};

    let orig = ttf_parser::Face::parse(bytes, 0)
        .map_err(|e| format!("cannot parse font {name}: {e}"))?;
    // Original GIDs for the used chars (+ .notdef, mandatory for subsetting).
    let mut ids: Vec<u16> = vec![0];
    for c in chars {
        if let Some(gid) = orig.glyph_index(*c) {
            if !ids.contains(&gid.0) {
                ids.push(gid.0);
            }
        }
    }
    if ids.len() <= 1 {
        return Err(format!("{name} covers none of the used glyphs"));
    }
    let scope = ReadScope::new(bytes);
    let font_file = scope
        .read::<FontData<'_>>()
        .map_err(|e| format!("cannot read font tables: {e}"))?;
    let provider = font_file
        .table_provider(0)
        .map_err(|e| format!("cannot read font tables: {e}"))?;
    if provider.has_table(allsorts::tag::CFF) || provider.has_table(allsorts::tag::CFF2) {
        return Err(format!("{name} has CFF outlines; a TrueType (.ttf) font is required"));
    }
    let subset_bytes = allsorts::subset::subset(
        &provider,
        &ids,
        &allsorts::subset::SubsetProfile::Pdf,
        allsorts::subset::CmapTarget::Unicode,
    )
    .map_err(|e| format!("font subsetting failed: {e}"))?;
    // Re-parse the SUBSET: the maps below must be in subset glyph space.
    let sub = ttf_parser::Face::parse(&subset_bytes, 0)
        .map_err(|e| format!("cannot parse subset font: {e}"))?;
    let upem = sub.units_per_em().max(1);
    let mut cp_map: BTreeMap<u32, u16> = BTreeMap::new();
    let mut widths: BTreeMap<u16, u16> = BTreeMap::new();
    let mut advances: HashMap<char, f64> = HashMap::new();
    for c in chars {
        if let Some(gid) = sub.glyph_index(*c) {
            cp_map.insert(*c as u32, gid.0);
            let adv = sub.glyph_hor_advance(gid).unwrap_or(0);
            widths.insert(gid.0, adv);
            advances.insert(*c, adv as f64);
        }
    }
    if cp_map.is_empty() {
        return Err(format!("{name} covers none of the used glyphs"));
    }
    let cap_units = sub
        .glyph_index('H')
        .and_then(|gid| sub.glyph_bounding_box(gid))
        .map(|r| (r.y_max - r.y_min) as f64)
        .filter(|h| *h > 0.0)
        .unwrap_or(upem as f64 * HELVETICA_CAP_RATIO as f64);
    let family = sub
        .names()
        .into_iter()
        .find(|n| n.name_id == ttf_parser::name_id::FAMILY)
        .and_then(|n| n.to_string())
        .unwrap_or_else(|| name.to_string());
    let (ascent, descent) = (sub.ascender(), sub.descender());
    let parsed = ParsedFont::with_glyph_data(
        subset_bytes,
        0,
        Some(family),
        cp_map,
        widths,
        upem,
        printpdf::FontMetrics { ascent, descent },
    );
    Ok((
        doc.add_font(&parsed),
        TextMetrics { upem: upem as f64, cap_units, advances },
    ))
}

/// Write one PDF page at `path`. Returns Err when there is nothing to draw.
pub fn write_pdf(
    rendered: &Rendered,
    path: &Path,
    paper: Paper,
    margin_mm: f64,
) -> Result<(), String> {
    if rendered.prims.is_empty() {
        return Err("nothing to render (no drawable entities)".into());
    }
    let fit = fit(
        rendered.bounds.unwrap_or((0.0, 0.0, 210.0, 297.0)),
        paper,
        margin_mm,
    );

    let mut doc = PdfDocument::new("dwg2pdf");

    // ── Pass 1: group text by resolved font, collect used characters ──
    let mut font_bytes: HashMap<String, Vec<u8>> = HashMap::new();
    let mut font_chars: HashMap<String, BTreeSet<char>> = HashMap::new();
    let mut prim_font: Vec<String> = Vec::new();
    for prim in &rendered.prims {
        if let Prim::Text { run, font } = prim {
            let key = font_key(font, &mut font_bytes);
            font_chars
                .entry(key.clone())
                .or_default()
                .extend(run.text.chars());
            prim_font.push(key);
        }
    }

    // ── Pass 2: embed every distinct font once ──
    let mut fonts: HashMap<String, ResolvedFont> = HashMap::new();
    for (key, chars) in &font_chars {
        if key == "builtin" {
            fonts.insert(key.clone(), ResolvedFont::Builtin);
            continue;
        }
        let (name, bytes) = if let Some(rest) = key.strip_prefix("file:") {
            match std::fs::read(rest) {
                Ok(b) => (rest.to_string(), b),
                Err(e) => {
                    eprintln!("dwg2pdf: cannot read font {rest}: {e}; using Helvetica");
                    fonts.insert(key.clone(), ResolvedFont::Builtin);
                    continue;
                }
            }
        } else if let Some(rest) = key.strip_prefix("mem:") {
            match font_bytes.get(rest) {
                Some(b) => (format!("embedded-font-{rest}"), b.clone()),
                None => continue,
            }
        } else {
            continue;
        };
        match embed_ttf(&mut doc, &name, &bytes, chars) {
            Ok((id, metrics)) => {
                fonts.insert(key.clone(), ResolvedFont::Embedded { id, metrics });
            }
            Err(e) => {
                eprintln!("dwg2pdf: {e}; using Helvetica");
                fonts.insert(key.clone(), ResolvedFont::Builtin);
            }
        }
    }

    // ── Graphics states for transparency ──
    let mut gs_cache: HashMap<u32, printpdf::ExtendedGraphicsStateId> = HashMap::new();
    let mut cur_alpha = 1.0f32;

    let mut ops: Vec<Op> = Vec::new();
    // White sheet background.
    ops.push(Op::SetFillColor {
        col: Color::Rgb(Rgb { r: 1.0, g: 1.0, b: 1.0, icc_profile: None }),
    });
    ops.push(Op::DrawPolygon {
        polygon: Polygon {
            rings: vec![PolygonRing {
                points: rect_points(0.0, 0.0, fit.page_w, fit.page_h),
            }],
            mode: PaintMode::Fill,
            winding_order: WindingOrder::NonZero,
        },
    });

    // Style state dedupe — Set* ops are emitted only on change.
    let mut cur_stroke: Option<(u8, u8, u8)> = None;
    let mut cur_lw: Option<u32> = None;
    let mut cur_fill: Option<(u8, u8, u8)> = None;
    let mut text_idx = 0usize;

    for prim in &rendered.prims {
        match prim {
            Prim::Stroke { pts, closed, rgb: color, width_mm, opacity } => {
                set_alpha(&mut doc, &mut gs_cache, &mut cur_alpha, &mut ops, *opacity);
                let key = (color[0], color[1], color[2]);
                if cur_stroke != Some(key) {
                    cur_stroke = Some(key);
                    ops.push(Op::SetOutlineColor { col: rgb(*color) });
                }
                // 0 mm = cosmetic hairline: PDF's zero-width line draws one
                // device pixel, matching AutoCAD's thinnest stroke.
                let lw_um = (width_mm * fit.scale * 1000.0).max(0.0) as u32;
                if cur_lw != Some(lw_um) {
                    cur_lw = Some(lw_um);
                    ops.push(Op::SetOutlineThickness {
                        pt: Pt(lw_um as f32 / 1000.0 * MM_TO_PT),
                    });
                }
                ops.push(Op::DrawLine {
                    line: Line {
                        points: pts
                            .iter()
                            .map(|&[x, y]| to_mm(x, y, &fit))
                            .collect(),
                        is_closed: *closed,
                    },
                });
            }
            Prim::Fill { rings, rgb: color, opacity } => {
                set_alpha(&mut doc, &mut gs_cache, &mut cur_alpha, &mut ops, *opacity);
                let key = (color[0], color[1], color[2]);
                if cur_fill != Some(key) {
                    cur_fill = Some(key);
                    ops.push(Op::SetFillColor { col: rgb(*color) });
                }
                ops.push(Op::DrawPolygon {
                    polygon: Polygon {
                        rings: rings
                            .iter()
                            .map(|ring| PolygonRing {
                                points: ring.iter().map(|&[x, y]| to_mm(x, y, &fit)).collect(),
                            })
                            .collect(),
                        mode: PaintMode::Fill,
                        winding_order: WindingOrder::NonZero,
                    },
                });
            }
            Prim::Text { run, .. } => {
                set_alpha(&mut doc, &mut gs_cache, &mut cur_alpha, &mut ops, run.opacity);
                let key = &prim_font[text_idx];
                text_idx += 1;
                let (font, width_du, size_pt) = match fonts.get(key) {
                    Some(ResolvedFont::Embedded { id, metrics }) => {
                        // Em size that yields the run's cap height, in
                        // drawing units → pt.
                        let em_du = run.height * metrics.upem / metrics.cap_units;
                        (
                            PdfFontHandle::External(id.clone()),
                            metrics.width(&run.text, run.height, run.width_factor.abs()),
                            (em_du * fit.scale * MM_TO_PT as f64).max(0.5) as f32,
                        )
                    }
                    _ => (
                        PdfFontHandle::Builtin(BuiltinFont::Helvetica),
                        0.6 * run.height * run.width_factor.abs()
                            * run.text.chars().count().max(1) as f64,
                        ((run.height / HELVETICA_CAP_RATIO as f64)
                            * fit.scale
                            * MM_TO_PT as f64)
                            .max(0.5) as f32,
                    ),
                };
                // Justification offsets along the baseline (axis_x) and up
                // (axis_y), in drawing units. Aligned(3)/fit(5) anchors are
                // the run's far end: draw the text ending there.
                let shift_x = match run.horizontal {
                    1 | 4 => -width_du * 0.5,
                    2 | 3 | 5 => -width_du,
                    _ => 0.0,
                };
                let shift_x = if run.backward { -shift_x } else { shift_x };
                let shift_y = match run.vertical {
                    2 => -run.height * 0.5,
                    3 => -run.height,
                    _ => 0.0,
                };
                let shift_y = if run.horizontal == 4 { -run.height * 0.5 } else { shift_y };
                let ox = run.anchor.x + run.axis_x.x * shift_x + run.axis_y.x * shift_y;
                let oy = run.anchor.y + run.axis_x.y * shift_x + run.axis_y.y * shift_y;
                let (x_pt, y_pt) = (
                    (ox * fit.scale + fit.ox) * MM_TO_PT as f64,
                    (oy * fit.scale + fit.oy) * MM_TO_PT as f64,
                );
                // Text matrix: baseline along axis_x scaled by the width
                // factor; upright along axis_y sheared by the oblique angle.
                // backward mirrors the baseline, upside_down rotates 180°.
                let sx = if run.backward { -1.0 } else { 1.0 };
                let sy = if run.upside_down { -1.0 } else { 1.0 };
                let wf = run.width_factor;
                let tan = run.oblique.tan();
                let (ax, ay) = (&run.axis_x, &run.axis_y);
                ops.push(Op::StartTextSection);
                ops.push(Op::SetFont {
                    font,
                    size: Pt(size_pt),
                });
                ops.push(Op::SetTextMatrix {
                    matrix: TextMatrix::Raw([
                        (ax.x * wf * sx * sy) as f32,
                        (ax.y * wf * sx * sy) as f32,
                        (ay.x * sy + ax.x * wf * sx * sy * tan) as f32,
                        (ay.y * sy + ax.y * wf * sx * sy * tan) as f32,
                        x_pt as f32,
                        y_pt as f32,
                    ]),
                });
                // ACI 7 and authored-white print black on white paper.
                let trgb = if run.aci7 || run.rgb == [255, 255, 255] {
                    [0, 0, 0]
                } else {
                    run.rgb
                };
                ops.push(Op::SetFillColor { col: rgb(trgb) });
                ops.push(Op::ShowText {
                    items: vec![TextItem::Text(run.text.clone())],
                });
                ops.push(Op::EndTextSection);
            }
            Prim::Image { tris, uvs, rgba, width, height, .. } => {
                let Some((origin, u_vec, v_vec)) = image_frame(tris, uvs) else {
                    continue;
                };
                // Map the image's unit square onto the quad: the XObject is
                // native-size at 72 dpi, then scaled to the u/v edge lengths,
                // rotated to the u direction and translated to the v=1 corner
                // (unit-square y grows up; uv v=0 is the top row).
                let corner = [origin[0] + v_vec[0], origin[1] + v_vec[1]];
                let to_pt = |p: [f64; 2]| {
                    (
                        ((p[0] * fit.scale + fit.ox) * MM_TO_PT as f64) as f32,
                        ((p[1] * fit.scale + fit.oy) * MM_TO_PT as f64) as f32,
                    )
                };
                let (cx, cy) = to_pt(corner);
                let u_pt = (
                    u_vec[0] * fit.scale * MM_TO_PT as f64,
                    u_vec[1] * fit.scale * MM_TO_PT as f64,
                );
                let v_pt = (
                    v_vec[0] * fit.scale * MM_TO_PT as f64,
                    v_vec[1] * fit.scale * MM_TO_PT as f64,
                );
                let u_len = (u_pt.0 * u_pt.0 + u_pt.1 * u_pt.1).sqrt();
                let v_len = (v_pt.0 * v_pt.0 + v_pt.1 * v_pt.1).sqrt();
                if u_len < 1e-6 || v_len < 1e-6 || *width == 0 || *height == 0 {
                    continue;
                }
                let id = doc.add_image(&RawImage {
                    pixels: RawImageData::U8(rgba.clone()),
                    width: *width as usize,
                    height: *height as usize,
                    data_format: RawImageFormat::RGBA8,
                    tag: Vec::new(),
                });
                ops.push(Op::SaveGraphicsState);
                // Clip to the picture's triangle region.
                ops.push(Op::DrawPolygon {
                    polygon: Polygon {
                        rings: tris
                            .chunks_exact(3)
                            .map(|t| PolygonRing {
                                points: t.iter().map(|&p| {
                                    let (x, y) = (
                                        p[0] * fit.scale + fit.ox,
                                        p[1] * fit.scale + fit.oy,
                                    );
                                    LinePoint {
                                        p: Point::new(Mm(x as f32), Mm(y as f32)),
                                        bezier: false,
                                    }
                                }).collect(),
                            })
                            .collect(),
                        mode: PaintMode::Clip,
                        winding_order: WindingOrder::NonZero,
                    },
                });
                ops.push(Op::UseXobject {
                    id,
                    transform: XObjectTransform {
                        translate_x: Some(Pt(cx)),
                        translate_y: Some(Pt(cy)),
                        rotate: Some(XObjectRotation {
                            angle_ccw_degrees: u_pt.1.atan2(u_pt.0).to_degrees() as f32,
                            rotation_center_x: printpdf::Px(0),
                            rotation_center_y: printpdf::Px(0),
                        }),
                        scale_x: Some((u_len / *width as f64) as f32),
                        scale_y: Some((v_len / *height as f64) as f32),
                        dpi: Some(72.0),
                    },
                });
                ops.push(Op::RestoreGraphicsState);
            }
        }
    }

    doc.pages.push(PdfPage::new(
        Mm(fit.page_w as f32),
        Mm(fit.page_h as f32),
        ops,
    ));
    let bytes = doc.save(&PdfSaveOptions::default(), &mut Vec::new());

    // Atomic write: temp beside the destination, then rename.
    let tmp = path.with_extension("pdf.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("cannot replace {}: {e}", path.display())
    })?;
    Ok(())
}

/// Load the ExtGState for `alpha` (registering it once per distinct value)
/// when the current alpha differs.
fn set_alpha(
    doc: &mut PdfDocument,
    cache: &mut HashMap<u32, printpdf::ExtendedGraphicsStateId>,
    cur: &mut f32,
    ops: &mut Vec<Op>,
    alpha: f32,
) {
    let alpha = alpha.clamp(0.0, 1.0);
    if (alpha - *cur).abs() <= 1e-4 {
        return;
    }
    let id = cache.entry(alpha.to_bits()).or_insert_with(|| {
        let mut gs = ExtendedGraphicsState::default();
        gs.set_current_stroke_alpha(alpha);
        gs.set_current_fill_alpha(alpha);
        doc.add_graphics_state(gs)
    });
    ops.push(Op::LoadGraphicsState { gs: id.clone() });
    *cur = alpha;
}

/// Affine frame of an image quad: origin at uv (0,0), u/v edges in drawing
/// units, solved from the first non-degenerate triangle.
fn image_frame(tris: &[[f64; 2]], uvs: &[[f32; 2]]) -> Option<([f64; 2], [f64; 2], [f64; 2])> {
    for (i, tri) in tris.chunks_exact(3).enumerate() {
        let (p0, p1, p2) = (tri[0], tri[1], tri[2]);
        let (u0, u1, u2) = (uvs[i * 3], uvs[i * 3 + 1], uvs[i * 3 + 2]);
        let du = [(u1[0] - u0[0]) as f64, (u2[0] - u0[0]) as f64];
        let dv = [(u1[1] - u0[1]) as f64, (u2[1] - u0[1]) as f64];
        let det = du[0] * dv[1] - du[1] * dv[0];
        if det.abs() < 1e-9 {
            continue;
        }
        // p = A + u*B1 + v*B2  ⇐  solve the 2x2 per axis.
        let (dp1, dp2) = ([p1[0] - p0[0], p1[1] - p0[1]], [p2[0] - p0[0], p2[1] - p0[1]]);
        let b1 = [
            (dp1[0] * dv[1] - dp2[0] * dv[0]) / det,
            (dp1[1] * dv[1] - dp2[1] * dv[0]) / det,
        ];
        let b2 = [
            (dp2[0] * du[0] - dp1[0] * du[1]) / det,
            (dp2[1] * du[0] - dp1[1] * du[1]) / det,
        ];
        let origin = [
            p0[0] - u0[0] as f64 * b1[0] - u0[1] as f64 * b2[0],
            p0[1] - u0[0] as f64 * b1[1] - u0[1] as f64 * b2[1],
        ];
        return Some((origin, b1, b2));
    }
    None
}

fn rgb([r, g, b]: [u8; 3]) -> Color {
    Color::Rgb(Rgb {
        r: r as f32 / 255.0,
        g: g as f32 / 255.0,
        b: b as f32 / 255.0,
        icc_profile: None,
    })
}

fn to_mm(x: f64, y: f64, fit: &Fit) -> LinePoint {
    LinePoint {
        p: Point::new(
            Mm((x * fit.scale + fit.ox) as f32),
            Mm((y * fit.scale + fit.oy) as f32),
        ),
        bezier: false,
    }
}

fn rect_points(x0: f64, y0: f64, w: f64, h: f64) -> Vec<LinePoint> {
    [(x0, y0), (x0 + w, y0), (x0 + w, y0 + h), (x0, y0 + h)]
        .iter()
        .map(|&(x, y)| LinePoint {
            p: Point::new(Mm(x as f32), Mm(y as f32)),
            bezier: false,
        })
        .collect()
}
