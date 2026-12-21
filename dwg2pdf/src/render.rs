//! CadDocument → flat 2D primitives via acadrust's display compiler.
//!
//! [`codec::render::compile`] resolves layers, colors, lineweights, linetype
//! dashes, hatch patterns, block expansion (dimensions, tables, multileaders),
//! SHX/stroke text, proxy graphics, raster images and layout viewports into a
//! camera-independent [`Scene`]. This module flattens that scene into the
//! [`Prim`]s the PDF backend draws, keeping each primitive's emission `order`
//! so wipeouts and draw order survive the trip to paper.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use codec::entities::{
    CheckedProxyGraphicRecord, EntityType, ExtendedEntityData, ProxyGraphicCommand,
    ProxyLegacyText, ProxyStyledUnicodeText, ProxyUnicodeText,
};
use codec::objects::ObjectType;
use codec::render::{
    self, CompileOptions, DisplaySpace, DrawPath, EntityRef, Fill, GlyphRun, LightingModel, Scene,
    Stroke, Style,
};
use codec::types::{aci_to_rgb, Color, Matrix4, Vector3};
use codec::CadDocument;

/// One drawable primitive in drawing units (treated as mm on the page).
#[derive(Debug)]
pub enum Prim {
    /// Polyline / polygon outline.
    Stroke {
        pts: Vec<[f64; 2]>,
        closed: bool,
        rgb: [u8; 3],
        /// Pen width in millimetres; 0 = hairline (one device pixel).
        width_mm: f64,
        opacity: f32,
    },
    /// Filled region; `rings` are closed loops filled non-zero. Solid
    /// hatches arrive as triangle rings; gradient hatches carry one
    /// averaged colour per triangle.
    Fill {
        rings: Vec<Vec<[f64; 2]>>,
        rgb: [u8; 3],
        opacity: f32,
    },
    /// A TrueType glyph run placed by the compiler. `font` is the file it
    /// resolved (or a caller/system fallback).
    Text { run: GlyphRun, font: FontSrc },
    /// A decoded raster image on a triangle fan (usually one quad). `uvs`
    /// matches `tris` vertex-for-vertex; v = 0 is the top image row. The
    /// RGBA channel already carries the picture's transparency.
    Image {
        tris: Vec<[f64; 2]>,
        uvs: Vec<[f32; 2]>,
        rgba: Vec<u8>,
        width: u32,
        height: u32,
    },
}

/// Where the PDF backend gets a glyph run's TrueType bytes.
#[derive(Debug, Clone)]
pub enum FontSrc {
    Path(PathBuf),
    Bytes(Vec<u8>),
}

/// What the compiler left out — reported with `--verbose`.
#[derive(Default, Debug)]
pub struct Stats {
    /// Entity/display kind → count skipped.
    pub skipped: std::collections::BTreeMap<String, u32>,
    /// Skip reason → count.
    pub reasons: std::collections::BTreeMap<String, u32>,
    /// Entity kinds drawn through a stand-in path.
    pub fallbacks: std::collections::BTreeMap<String, u32>,
    /// Font files text styles asked for that were not found.
    pub missing_fonts: Vec<String>,
}

pub struct Rendered {
    /// Primitives in emission (draw) order — already sorted.
    pub prims: Vec<Prim>,
    /// Content bounds in drawing units, or `None` for an empty scene.
    pub bounds: Option<(f64, f64, f64, f64)>,
    pub stats: Stats,
}

/// Render model space (default) or a named layout's paper space.
pub fn render_document(
    doc: &CadDocument,
    layout: Option<&str>,
    cli_font: Option<&Path>,
    extra_font_dirs: &[PathBuf],
) -> Rendered {
    let space = match layout {
        None => DisplaySpace::Model,
        Some(name) => DisplaySpace::Layout(resolve_layout_name(doc, name)),
    };
    let mut font_dirs = font_dirs(cli_font, extra_font_dirs);
    // Fonts the styles name but the machine lacks: substitute a broad-
    // coverage TTF so the text is still drawn (the built-in stroke font
    // covers no Cyrillic/CJK). `.ttf` names substitute in memory; other
    // names (SHX etc.) resolve only through a real `<name>.ttf` file in a
    // font dir, so they are staged in a temp dir removed after compiling.
    let subst_dir = std::env::temp_dir().join(format!("dwg2pdf-fonts-{}", std::process::id()));
    let font_files = font_substitutes(doc, &font_dirs, cli_font, &subst_dir);
    if subst_dir.is_dir() {
        font_dirs.push(subst_dir.clone());
    }
    let make_options = |space: DisplaySpace| CompileOptions {
        font_dirs: font_dirs.clone(),
        font_files: font_files.clone(),
        resource_dirs: Vec::new(),
        space,
        // Print semantics: non-plottable layers and Defpoints stay out.
        skip_non_plot_layers: true,
        ..CompileOptions::default()
    };
    let mut scene = compile_space(doc, &make_options(space));
    // A drawing whose model space is empty often keeps its sheet in a
    // layout (a СПДС format frame, for example): fall back to the first
    // paper-space layout that draws anything.
    if layout.is_none() && scene_is_empty(&scene) {
        for (name, _block) in paper_layouts(doc) {
            scene = compile_space(doc, &make_options(DisplaySpace::Layout(name)));
            if !scene_is_empty(&scene) {
                break;
            }
        }
    }
    if std::env::var_os("DWG2PDF_DEBUG_GLYPHS").is_some() {
        for g in scene.glyphs.iter().take(30) {
            eprintln!("glyph font={:?} text={:?}", g.font, g.text);
        }
    }
    // The staged substitutes are NOT removed here: glyph runs that resolved
    // to them carry `FontSrc::Path` into the returned prims, and write_pdf
    // embeds from those files after this function returns. They are a few
    // small files in the system temp dir, left for the OS to clean up.
    flatten(&scene, cli_font)
}

/// TrueType bytes for substitution: the `--font` file when given, else the
/// first readable broad-coverage system font.
fn substitute_bytes(cli_font: Option<&Path>) -> Option<Vec<u8>> {
    cli_font
        .and_then(|p| std::fs::read(p).ok())
        .or_else(|| {
            system_ttf_candidates()
                .iter()
                .find_map(|p| std::fs::read(p).ok())
        })
}

/// In-memory `(name, bytes)` pairs for `CompileOptions::font_files`. Names
/// ending in .ttf/.ttc/.otf go straight to the list; other names stage a
/// `<basename>.ttf` copy inside `subst_dir` (created on first use).
fn font_substitutes(
    doc: &CadDocument,
    font_dirs: &[PathBuf],
    cli_font: Option<&Path>,
    subst_dir: &PathBuf,
) -> Vec<(String, Vec<u8>)> {
    let Some(bytes) = substitute_bytes(cli_font) else {
        return Vec::new();
    };
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    let mut staged = false;
    for style in doc.text_styles.iter() {
        if style.is_shape_file {
            // Shape files carry numbered symbols, not text — a substitute
            // font would draw them wrong.
            continue;
        }
        for name in [
            &style.font_file,
            &style.true_type_font,
            &style.big_font_file,
        ] {
            if name.is_empty() || font_on_disk(font_dirs, name) {
                continue;
            }
            if out.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)) {
                continue;
            }
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".ttf") || lower.ends_with(".ttc") || lower.ends_with(".otf") {
                out.push((name.clone(), bytes.clone()));
            } else {
                let Some(base) = std::path::Path::new(name)
                    .file_name()
                    .map(|f| f.to_string_lossy().into_owned())
                else {
                    continue;
                };
                if !staged && std::fs::create_dir_all(&subst_dir).is_err() {
                    return out;
                }
                staged = true;
                let _ = std::fs::write(subst_dir.join(format!("{base}.ttf")), &bytes);
            }
        }
    }
    out
}

/// Mirror of the compiler's `find_font_file`: the name or its basename,
/// each tried bare and with a font extension appended.
fn font_on_disk(dirs: &[PathBuf], name: &str) -> bool {
    if std::path::Path::new(name).is_file() {
        return true;
    }
    let basename = std::path::Path::new(name)
        .file_name()
        .and_then(|f| f.to_str())
        .filter(|f| *f != name);
    for dir in dirs {
        for candidate in [Some(name), basename].into_iter().flatten() {
            for ext in ["shp", "shx", "ttf", ""] {
                let path = if ext.is_empty() {
                    dir.join(candidate)
                } else {
                    dir.join(format!("{candidate}.{ext}"))
                };
                if path.is_file() {
                    return true;
                }
            }
        }
    }
    false
}

// ── Saved proxy graphics ────────────────────────────────────────────────────

/// Compile `options.space` and add prims for the entities `compile` leaves
/// out: registered-class objects whose only picture is the proxy-graphics
/// snapshot the authoring application saved inside the entity (the СПДС
/// GraphiCS "Format" frame, layout print configs, dynamic blocks).
fn compile_space(doc: &CadDocument, options: &CompileOptions) -> Scene {
    let mut scene = render::compile(doc, options);
    if let Some(block) = space_block_name(doc, &options.space) {
        inject_saved_proxies(doc, &block, options.skip_non_plot_layers, &mut scene);
    }
    scene
}

fn scene_is_empty(scene: &Scene) -> bool {
    scene.strokes.is_empty()
        && scene.fills.is_empty()
        && scene.glyphs.is_empty()
        && scene.pictures.is_empty()
}

/// Block-record name a `DisplaySpace` draws from.
fn space_block_name(doc: &CadDocument, space: &DisplaySpace) -> Option<String> {
    match space {
        DisplaySpace::Model => Some("*Model_Space".to_string()),
        DisplaySpace::Layout(name) => doc
            .objects
            .values()
            .filter_map(|o| match o {
                ObjectType::Layout(l) => Some(l),
                _ => None,
            })
            .find(|l| l.name.eq_ignore_ascii_case(name))
            .and_then(|l| doc.block_records.iter().find(|r| r.handle == l.block_record))
            .map(|r| r.name.clone()),
    }
}

/// Paper-space layouts as `(display name, block name)` pairs in tab order.
fn paper_layouts(doc: &CadDocument) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for o in doc.objects.values() {
        let ObjectType::Layout(l) = o else { continue };
        let Some(br) = doc.block_records.iter().find(|r| r.handle == l.block_record) else {
            continue;
        };
        if br.name.eq_ignore_ascii_case("*Model_Space") {
            continue;
        }
        out.push((l.tab_order, l.name.clone(), br.name.clone()));
    }
    out.sort_by_key(|(order, _, _)| *order);
    out.into_iter().map(|(_, name, block)| (name, block)).collect()
}

/// The layer rejects drawing the way `CompileOptions` print semantics do.
fn layer_blocked(doc: &CadDocument, name: &str, skip_non_plot: bool) -> bool {
    doc.layers
        .iter()
        .find(|l| l.name.eq_ignore_ascii_case(name))
        .is_some_and(|l| l.is_off() || l.is_frozen() || (skip_non_plot && !l.is_plottable))
}

/// Variants `compile` drops without drawing: their only picture is the
/// proxy-graphics metafile saved in the entity's graphic data.
fn proxy_only(data: &ExtendedEntityData) -> bool {
    matches!(
        data,
        ExtendedEntityData::Format(_)
            | ExtendedEntityData::LayoutPrintConfig(_)
            | ExtendedEntityData::DynamicBlock(_)
    )
}

/// Replay each skipped entity's saved proxy metafile into `scene`.
fn inject_saved_proxies(doc: &CadDocument, block: &str, skip_non_plot: bool, scene: &mut Scene) {
    let mut order = scene
        .strokes
        .iter()
        .map(|s| s.order)
        .chain(scene.fills.iter().map(|f| f.order))
        .chain(scene.glyphs.iter().map(|g| g.order))
        .chain(scene.pictures.iter().map(|p| p.order))
        .max()
        .unwrap_or(0);
    for entity in doc.entities_in_block(block) {
        let EntityType::Extended(extended) = entity else {
            continue;
        };
        if !proxy_only(&extended.data)
            || layer_blocked(doc, &entity.common().layer, skip_non_plot)
            || entity.common().invisible
        {
            continue;
        }
        let Some(Ok(graphics)) = entity.checked_proxy_graphics() else {
            continue;
        };
        let mut replay = ProxyReplay::new(entity);
        replay.order = order;
        for record in &graphics.records {
            replay.record(record, doc, scene);
        }
        order = replay.order;
        for (record_type, count) in &replay.unsupported {
            scene.skipped.push(render::SkippedEntity {
                kind: format!("ProxyRecord{record_type}"),
                reason: format!("{count} proxy records are not drawn"),
                source: replay.source.clone(),
            });
        }
    }
}

/// Drawing state for one entity's proxy-graphics metafile. Records are a
/// flat stream: style records (color, line weight, fill) set the pen, a
/// push/pop transform stack nests coordinate frames, and the rest emit
/// geometry in the pen that is current when they arrive.
struct ProxyReplay {
    saved: Vec<Matrix4>,
    transform: Matrix4,
    fill: bool,
    color: Color,
    lineweight_mm: f64,
    /// Record-1 bounds; rays and xlines clip to them.
    extents: Option<(Vector3, Vector3)>,
    layer: String,
    /// Entity color resolved to RGB; ByLayer/ByBlock pens use it.
    base_rgb: [u8; 3],
    base_aci7: bool,
    base_lineweight_mm: f64,
    source: EntityRef,
    order: u32,
    unsupported: std::collections::BTreeMap<u32, u32>,
}

/// Entity/pen color → (rgb, is-ACI-7). ByLayer and friends report black —
/// the caller substitutes the resolved fallback.
fn color_rgb(color: &Color) -> ([u8; 3], bool) {
    match color {
        Color::Rgb { r, g, b } => ([*r, *g, *b], false),
        Color::Index(7) => ([255, 255, 255], true),
        Color::Index(i) => (
            aci_to_rgb(*i).map(|(r, g, b)| [r, g, b]).unwrap_or([0, 0, 0]),
            false,
        ),
        _ => ([0, 0, 0], false),
    }
}

/// A record-29 matrix is the 16 row-major entries of an ODA GeMatrix3d
/// applied to row vectors (`p' = p·M`, translation in the last row).
/// `Matrix4` applies column vectors, so the entries land transposed.
fn oda_matrix(m: &[f64; 16]) -> Matrix4 {
    Matrix4 {
        m: [
            [m[0], m[4], m[8], m[12]],
            [m[1], m[5], m[9], m[13]],
            [m[2], m[6], m[10], m[14]],
            [m[3], m[7], m[11], m[15]],
        ],
    }
}

fn f64s(data: &[u8]) -> Option<Vec<f64>> {
    if data.len() % 8 != 0 {
        return None;
    }
    data.chunks_exact(8)
        .map(|c| Some(f64::from_le_bytes(c.try_into().ok()?)))
        .collect()
}

/// `center + u·r·cos t + v·r·sin t` sampled over `sweep`.
fn arc_points(
    center: Vector3,
    radius: f64,
    normal: Vector3,
    start_dir: Vector3,
    sweep: f64,
) -> Vec<Vector3> {
    let n = {
        let l = normal.length();
        if l > 1e-9 {
            normal * (1.0 / l)
        } else {
            Vector3::UNIT_Z
        }
    };
    let u = {
        let d = start_dir - n * start_dir.dot(&n);
        let l = d.length();
        if l > 1e-9 {
            d * (1.0 / l)
        } else {
            // Any in-plane axis works for a full circle.
            let seed = if n.x.abs() < 0.9 {
                Vector3::UNIT_X
            } else {
                Vector3::UNIT_Y
            };
            let d = seed - n * seed.dot(&n);
            d * (1.0 / d.length().max(1e-9))
        }
    };
    let v = n.cross(&u);
    let steps = ((sweep.abs() / (std::f64::consts::TAU / 96.0)).ceil() as usize).max(8);
    (0..=steps)
        .map(|i| {
            let t = sweep * i as f64 / steps as f64;
            center + u * (radius * t.cos()) + v * (radius * t.sin())
        })
        .collect()
}

/// Circumcenter/radius/normal of the circle through three points.
fn circle3(points: [Vector3; 3]) -> Option<(Vector3, f64, Vector3)> {
    let [a, b, c] = points;
    let ab = b - a;
    let ac = c - a;
    let n = ab.cross(&ac);
    let n2 = n.length();
    if n2 < 1e-9 {
        return None;
    }
    let offset = (n.cross(&ab) * ac.dot(&ac) + ac.cross(&n) * ab.dot(&ab)) / (2.0 * n2 * n2);
    let center = a + offset;
    Some((center, offset.length(), n * (1.0 / n2)))
}

/// Clip the line through `a` direction `d` to the slab `[t0, t1]` intersected
/// with the `extents` box; `None` when no part lies inside.
fn clip_segment(
    a: Vector3,
    d: Vector3,
    mut t0: f64,
    mut t1: f64,
    extents: (Vector3, Vector3),
) -> Option<(Vector3, Vector3)> {
    let dir = [d.x, d.y, d.z];
    let lo = [extents.0.x, extents.0.y, extents.0.z];
    let hi = [extents.1.x, extents.1.y, extents.1.z];
    let p = [a.x, a.y, a.z];
    for i in 0..3 {
        if dir[i].abs() < 1e-12 {
            if p[i] < lo[i].min(hi[i]) || p[i] > lo[i].max(hi[i]) {
                return None;
            }
            continue;
        }
        let ta = (lo[i] - p[i]) / dir[i];
        let tb = (hi[i] - p[i]) / dir[i];
        t0 = t0.max(ta.min(tb));
        t1 = t1.min(ta.max(tb));
        if t0 > t1 {
            return None;
        }
    }
    Some((a + d * t0, a + d * t1))
}

/// Decode a codepage byte string (LegacyText) with the drawing's DWGCODEPAGE.
fn decode_bytes(doc: &CadDocument, bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    codepage_encoding(&doc.header.code_page)
        .decode(&bytes[..end])
        .0
        .into_owned()
}

fn codepage_encoding(name: &str) -> &'static encoding_rs::Encoding {
    use encoding_rs::*;
    match name.to_ascii_uppercase().as_str() {
        "ANSI_874" => WINDOWS_874,
        "ANSI_932" | "DOS932" => SHIFT_JIS,
        "ANSI_936" => GBK,
        "ANSI_949" => EUC_KR,
        "ANSI_950" => BIG5,
        "ANSI_1250" => WINDOWS_1250,
        "ANSI_1251" => WINDOWS_1251,
        "ANSI_1253" => WINDOWS_1253,
        "ANSI_1254" => WINDOWS_1254,
        "ANSI_1255" => WINDOWS_1255,
        "ANSI_1256" => WINDOWS_1256,
        "ANSI_1257" => WINDOWS_1257,
        "ANSI_1258" => WINDOWS_1258,
        "UTF-8" | "UTF8" => UTF_8,
        _ => WINDOWS_1252,
    }
}

impl ProxyReplay {
    fn new(entity: &EntityType) -> Self {
        let (base_rgb, base_aci7) = color_rgb(&entity.common().color);
        let lw = entity
            .common()
            .line_weight
            .millimeters()
            .unwrap_or(0.0);
        Self {
            saved: Vec::new(),
            transform: Matrix4::identity(),
            fill: true,
            color: entity.common().color,
            lineweight_mm: lw,
            extents: None,
            layer: entity.common().layer.clone(),
            base_rgb,
            base_aci7,
            base_lineweight_mm: lw,
            source: EntityRef {
                handle: entity.common().handle,
                insert_path: Arc::from([]),
            },
            order: 0,
            unsupported: std::collections::BTreeMap::new(),
        }
    }

    fn style(&self) -> Arc<Style> {
        let (rgb, aci7) = match self.color {
            Color::ByLayer | Color::ByBlock | Color::None => (self.base_rgb, self.base_aci7),
            _ => color_rgb(&self.color),
        };
        Arc::new(Style {
            layer: self.layer.clone(),
            aci7,
            rgb,
            opacity: 1.0,
            lineweight_mm: self.lineweight_mm,
            cosmetic: self.lineweight_mm <= 0.0,
            sheet: false,
        })
    }

    /// World-space `pts` → a Stroke; shorter than two points draws nothing.
    fn stroke(&mut self, pts: Vec<Vector3>, closed: bool, scene: &mut Scene) {
        let pts: Vec<Vector3> = pts
            .into_iter()
            .map(|p| self.transform.transform_point(p))
            .collect();
        if pts.len() < 2 {
            return;
        }
        self.order += 1;
        scene.strokes.push(Stroke {
            points: pts,
            closed,
            dot: false,
            style: self.style(),
            source: self.source.clone(),
            path: DrawPath::Fallback,
            curves: Vec::new(),
            pattern: None,
            order: self.order,
        });
    }

    /// A polygon strokes its outline and, while fill is on, fan-fills.
    fn polygon(&mut self, pts: Vec<Vector3>, scene: &mut Scene) {
        if self.fill && pts.len() >= 3 {
            let w: Vec<Vector3> = pts
                .iter()
                .map(|p| self.transform.transform_point(*p))
                .collect();
            let tris: Vec<Vector3> = (1..w.len() - 1)
                .flat_map(|i| [w[0], w[i], w[i + 1]])
                .collect();
            self.order += 1;
            scene.fills.push(Fill {
                triangles: tris,
                style: self.style(),
                source: self.source.clone(),
                path: DrawPath::Fallback,
                background: false,
                vertex_rgb: Vec::new(),
                normals: Vec::new(),
                lighting: LightingModel::None,
                analytic: None,
                order: self.order,
            });
        }
        self.stroke(pts, true, scene);
    }

    fn glyph(
        &mut self,
        scene: &mut Scene,
        text: &str,
        font: String,
        position: Vector3,
        normal: Vector3,
        direction: Vector3,
        height: f64,
        width_factor: f64,
        oblique: f64,
        backward: bool,
        upside_down: bool,
    ) {
        if text.is_empty() {
            return;
        }
        let dir_w = self.transform.transform_direction(direction);
        let scale = dir_w.length().max(1e-9);
        let axis_x = dir_w * (1.0 / scale);
        let normal_w = {
            let n = self.transform.transform_direction(normal);
            let l = n.length();
            if l > 1e-9 {
                n * (1.0 / l)
            } else {
                Vector3::UNIT_Z
            }
        };
        let axis_y = {
            let y = normal_w.cross(&axis_x);
            let l = y.length();
            if l > 1e-9 {
                y * (1.0 / l)
            } else {
                Vector3::new(-axis_x.y, axis_x.x, 0.0)
            }
        };
        let (rgb, aci7) = match self.color {
            Color::ByLayer | Color::ByBlock | Color::None => (self.base_rgb, self.base_aci7),
            _ => color_rgb(&self.color),
        };
        self.order += 1;
        scene.glyphs.push(GlyphRun {
            text: text.to_string(),
            anchor: self.transform.transform_point(position),
            rotation: 0.0,
            height: height.abs().max(1e-6) * scale,
            width_factor: if width_factor == 0.0 {
                1.0
            } else {
                width_factor
            },
            horizontal: 0,
            vertical: 0,
            normal: normal_w,
            axis_x,
            axis_y,
            oblique,
            backward,
            upside_down,
            font,
            font_path: PathBuf::new(),
            rgb,
            aci7,
            opacity: 1.0,
            source: self.source.clone(),
            order: self.order,
        });
    }

    fn record(&mut self, record: &CheckedProxyGraphicRecord, doc: &CadDocument, scene: &mut Scene) {
        use CheckedProxyGraphicRecord as R;
        use ProxyGraphicCommand as C;
        match record {
            R::FillOff => self.fill = false,
            R::UnicodeText(t) => self.unicode_text(t, scene),
            R::Unknown { record_type, .. } => {
                *self.unsupported.entry(*record_type).or_default() += 1
            }
            R::Command(command) => match command {
                C::Extents([a, b]) => self.extents = Some((*a, *b)),
                C::Polyline(points) => self.stroke(points.clone(), false, scene),
                C::Polygon(points) => self.polygon(points.clone(), scene),
                C::PolylineWithNormal { vertices, .. } => {
                    self.stroke(vertices.clone(), false, scene)
                }
                C::LwPolyline(pl) => {
                    let z = pl.elevation.unwrap_or(0.0);
                    let pts = pl
                        .points
                        .iter()
                        .map(|[x, y]| Vector3::new(*x, *y, z))
                        .collect();
                    self.stroke(pts, pl.flags & 1 != 0, scene);
                }
                C::Circle {
                    center,
                    radius,
                    normal,
                } => self.stroke(
                    arc_points(*center, *radius, *normal, Vector3::ZERO, std::f64::consts::TAU),
                    true,
                    scene,
                ),
                C::Circle3(points) => {
                    if let Some((c, r, n)) = circle3(*points) {
                        self.stroke(
                            arc_points(c, r, n, Vector3::ZERO, std::f64::consts::TAU),
                            true,
                            scene,
                        );
                    }
                }
                C::CircularArc {
                    center,
                    radius,
                    normal,
                    start_direction,
                    sweep_angle,
                    ..
                } => self.stroke(
                    arc_points(*center, *radius, *normal, *start_direction, *sweep_angle),
                    false,
                    scene,
                ),
                C::CircularArc3 { points, .. } => {
                    let [a, mid, c] = *points;
                    if let Some((center, radius, normal)) = circle3([a, mid, c]) {
                        let u = (a - center) * (1.0 / radius.max(1e-9));
                        let v = normal.cross(&u);
                        let angle = |p: Vector3| {
                            let d = p - center;
                            let mut t = (d.dot(&v)).atan2(d.dot(&u));
                            if t < 0.0 {
                                t += std::f64::consts::TAU;
                            }
                            t
                        };
                        let tm = angle(mid);
                        let tc = angle(c);
                        let sweep = if tc > tm { tc } else { tc - std::f64::consts::TAU };
                        self.stroke(arc_points(center, radius, normal, u, sweep), false, scene);
                    }
                }
                C::XLine([a, b]) | C::Ray([a, b]) => {
                    if let Some(extents) = self.extents {
                        let d = *b - *a;
                        let l = d.length();
                        if l > 1e-9 {
                            let dir = d * (1.0 / l);
                            let t0 = if matches!(command, C::Ray(_)) {
                                0.0
                            } else {
                                f64::NEG_INFINITY
                            };
                            if let Some((p0, p1)) =
                                clip_segment(*a, dir, t0, f64::INFINITY, extents)
                            {
                                self.stroke(vec![p0, p1], false, scene);
                            }
                        }
                    }
                }
                C::Mesh {
                    rows,
                    columns,
                    vertices,
                    ..
                } => {
                    let (r, c) = (*rows as usize, *columns as usize);
                    if r * c <= vertices.len() {
                        for row in 0..r {
                            self.stroke(
                                vertices[row * c..(row + 1) * c].to_vec(),
                                false,
                                scene,
                            );
                        }
                        for col in 0..c {
                            self.stroke(
                                (0..r).map(|row| vertices[row * c + col]).collect(),
                                false,
                                scene,
                            );
                        }
                    }
                }
                C::Shell {
                    vertices,
                    face_list,
                    ..
                } => {
                    let mut i = 0usize;
                    while i < face_list.len() {
                        let n = face_list[i].unsigned_abs() as usize;
                        if i + 1 + n > face_list.len() {
                            break;
                        }
                        let pts: Vec<Vector3> = face_list[i + 1..i + 1 + n]
                            .iter()
                            .filter_map(|&k| vertices.get(k as usize).copied())
                            .collect();
                        self.stroke(pts, true, scene);
                        i += 1 + n;
                    }
                }
                C::PushTransform(m) => {
                    self.saved.push(self.transform);
                    self.transform = self.transform * oda_matrix(m);
                }
                C::PushTransform2(data) => {
                    if let Some(v) = f64s(data) {
                        if let Ok(m) = <[f64; 16]>::try_from(v.as_slice()) {
                            self.saved.push(self.transform);
                            self.transform = self.transform * oda_matrix(&m);
                        }
                    }
                }
                C::PopTransform => {
                    self.transform = self.saved.pop().unwrap_or_else(Matrix4::identity)
                }
                C::ColorIndex(i) => self.color = Color::from_index(*i as i16),
                C::EncodedColor(v) => self.color = Color::from_true_color_value(*v as i32),
                C::Fill(on) => self.fill = *on,
                C::LineWeight(lw) => {
                    self.lineweight_mm = if *lw >= 0 {
                        *lw as f64 / 100.0
                    } else {
                        self.base_lineweight_mm
                    }
                }
                C::StyledUnicodeText(t) => self.styled_text(t, scene),
                C::LegacyText(t) => self.legacy_text(t, doc, scene),
                C::LayerIndex(_)
                | C::LineTypeIndex(_)
                | C::LineTypeScale(_)
                | C::Thickness(_)
                | C::SelectionMarker(_)
                | C::PlotStyleName(_)
                | C::PushClip(_)
                | C::PopClip
                | C::Compatibility51Zero => {}
            },
        }
    }

    fn unicode_text(&mut self, t: &ProxyUnicodeText, scene: &mut Scene) {
        self.glyph(
            scene,
            &t.text,
            "Standard".to_string(),
            t.position,
            t.normal,
            t.direction,
            t.height,
            t.width_factor,
            t.oblique_angle,
            false,
            false,
        );
    }

    fn styled_text(&mut self, t: &ProxyStyledUnicodeText, scene: &mut Scene) {
        let font = if !t.font_file.is_empty() {
            t.font_file.clone()
        } else {
            t.family.clone()
        };
        self.glyph(
            scene,
            &t.text,
            font,
            t.position,
            t.normal,
            t.direction,
            t.height,
            t.width_factor,
            t.oblique_angle,
            t.text_flags[0],
            t.text_flags[1],
        );
    }

    fn legacy_text(&mut self, t: &ProxyLegacyText, doc: &CadDocument, scene: &mut Scene) {
        let font = t
            .styling
            .as_ref()
            .and_then(|s| {
                let end = s
                    .font_file
                    .iter()
                    .position(|&b| b == 0)
                    .unwrap_or(s.font_file.len());
                (end > 0).then(|| String::from_utf8_lossy(&s.font_file[..end]).into_owned())
            })
            .unwrap_or_else(|| "Standard".to_string());
        let text = decode_bytes(doc, &t.text);
        let (backward, upside_down) = t
            .styling
            .as_ref()
            .map(|s| (s.text_flags[0], s.text_flags[1]))
            .unwrap_or((false, false));
        self.glyph(
            scene,
            &text,
            font,
            t.position,
            t.normal,
            t.direction,
            t.height,
            t.width_factor,
            t.oblique_angle,
            backward,
            upside_down,
        );
    }
}

/// Accepts a layout display name ("Layout1") or a raw block-record name
/// ("*Paper_Space"); returns the display name `DisplaySpace::Layout` wants.
fn resolve_layout_name(doc: &CadDocument, name: &str) -> String {
    for object in doc.objects.values() {
        if let ObjectType::Layout(l) = object {
            let display = l.name.eq_ignore_ascii_case(name);
            let raw = doc
                .block_records
                .iter()
                .find(|r| r.handle == l.block_record)
                .map(|r| r.name.eq_ignore_ascii_case(name))
                .unwrap_or(false);
            if display || raw {
                return l.name.clone();
            }
        }
    }
    name.to_string()
}

/// Directories the compiler searches for SHX/TTF files named by text
/// styles: the `--font-dir` dirs first, then `--font`'s directory, then
/// the system font dirs.
fn font_dirs(cli_font: Option<&Path>, extra: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = extra.to_vec();
    if let Some(dir) = cli_font.and_then(|p| p.parent()) {
        dirs.push(dir.to_path_buf());
    }
    #[cfg(windows)]
    {
        let win = std::env::var_os("WINDIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        dirs.push(win.join("Fonts"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    for d in [
        "/usr/share/fonts",
        "/usr/local/share/fonts",
        "~/.fonts",
        "~/.local/share/fonts",
    ] {
        dirs.push(PathBuf::from(d));
    }
    #[cfg(target_os = "macos")]
    for d in ["/Library/Fonts", "/System/Library/Fonts"] {
        dirs.push(PathBuf::from(d));
    }
    dirs
}

// ── Scene flattening ────────────────────────────────────────────────────────

/// ACI 7 and authored-white print black on white paper.
fn paper_rgb(rgb: [u8; 3], aci7: bool) -> [u8; 3] {
    if aci7 || rgb == [255, 255, 255] {
        [0, 0, 0]
    } else {
        rgb
    }
}

fn xy(v: Vector3) -> [f64; 2] {
    [v.x, v.y]
}

fn flatten(scene: &Scene, cli_font: Option<&Path>) -> Rendered {
    // Tag every primitive with its emission order, then stable-sort:
    // a wipeout's background fill lands on top of what it masks.
    let mut ordered: Vec<(u32, Prim)> = Vec::new();

    for s in &scene.strokes {
        let rgb = paper_rgb(s.style.rgb, s.style.aci7);
        if s.dot {
            // Linetype dot: a small "+" at the point, ~0.3 mm across.
            let [x, y] = s.points.first().map(|p| xy(*p)).unwrap_or([0.0, 0.0]);
            let arm = 0.15;
            ordered.push((
                s.order,
                Prim::Stroke {
                    pts: vec![[x - arm, y], [x + arm, y]],
                    closed: false,
                    rgb,
                    width_mm: 0.0,
                    opacity: s.style.opacity,
                },
            ));
            ordered.push((
                s.order,
                Prim::Stroke {
                    pts: vec![[x, y - arm], [x, y + arm]],
                    closed: false,
                    rgb,
                    width_mm: 0.0,
                    opacity: s.style.opacity,
                },
            ));
            continue;
        }
        let pts: Vec<[f64; 2]> = s.points.iter().map(|p| xy(*p)).collect();
        if pts.len() < 2 {
            continue;
        }
        ordered.push((
            s.order,
            Prim::Stroke {
                pts,
                closed: s.closed,
                rgb,
                width_mm: s.style.lineweight_mm,
                opacity: s.style.opacity,
            },
        ));
    }

    for f in &scene.fills {
        let base = if f.background {
            [255, 255, 255]
        } else {
            paper_rgb(f.style.rgb, f.style.aci7)
        };
        let tris: Vec<[Vector3; 3]> = f
            .triangles
            .chunks_exact(3)
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        if f.vertex_rgb.len() == f.triangles.len() && !tris.is_empty() {
            // Gradient / per-vertex colours: one fill per triangle with the
            // triangle's averaged colour.
            for (i, tri) in tris.iter().enumerate() {
                let rgb = if f.background {
                    base
                } else {
                    let avg = |c: usize| {
                        ((f.vertex_rgb[i * 3][c] as u32
                            + f.vertex_rgb[i * 3 + 1][c] as u32
                            + f.vertex_rgb[i * 3 + 2][c] as u32)
                            / 3) as u8
                    };
                    paper_rgb([avg(0), avg(1), avg(2)], false)
                };
                ordered.push((
                    f.order,
                    Prim::Fill {
                        rings: vec![tri.iter().map(|p| xy(*p)).collect()],
                        rgb,
                        opacity: f.style.opacity,
                    },
                ));
            }
        } else if !tris.is_empty() {
            ordered.push((
                f.order,
                Prim::Fill {
                    rings: tris.iter().map(|t| t.iter().map(|p| xy(*p)).collect()).collect(),
                    rgb: base,
                    opacity: f.style.opacity,
                },
            ));
        }
    }

    for g in &scene.glyphs {
        match resolve_font(g, scene, cli_font) {
            Some(font) => ordered.push((g.order, Prim::Text { run: g.clone(), font })),
            // No usable TTF anywhere — draw the run with the built-in
            // stroke font rather than dropping the text.
            None => {
                for s in render::glyph_run_strokes(g) {
                    let pts: Vec<[f64; 2]> = s.points.iter().map(|p| xy(*p)).collect();
                    if pts.len() < 2 {
                        continue;
                    }
                    ordered.push((
                        g.order,
                        Prim::Stroke {
                            pts,
                            closed: s.closed,
                            rgb: paper_rgb(s.style.rgb, s.style.aci7),
                            width_mm: 0.0,
                            opacity: s.style.opacity,
                        },
                    ));
                }
            }
        }
    }

    for p in &scene.pictures {
        let tris: Vec<[f64; 2]> = p.triangles.iter().map(|v| xy(*v)).collect();
        if tris.len() < 3 || tris.len() != p.uvs.len() {
            continue;
        }
        ordered.push((
            p.order,
            Prim::Image {
                tris,
                uvs: p.uvs.clone(),
                rgba: p.rgba.clone(),
                width: p.width,
                height: p.height,
            },
        ));
    }

    ordered.sort_by_key(|(order, _)| *order);
    let prims: Vec<Prim> = ordered.into_iter().map(|(_, p)| p).collect();

    let bounds = scene
        .bounds_min_max()
        .map(|(min, max)| (min.x, min.y, max.x, max.y));

    let mut stats = Stats::default();
    for e in &scene.skipped {
        *stats.skipped.entry(e.kind.clone()).or_default() += 1;
        *stats.reasons.entry(e.reason.clone()).or_default() += 1;
    }
    for e in &scene.fallbacks {
        *stats.fallbacks.entry(e.kind.clone()).or_default() += 1;
    }
    stats.missing_fonts = scene.missing_fonts.clone();

    Rendered { prims, bounds, stats }
}

/// Pick TrueType bytes for a glyph run: the file the compiler resolved,
/// then in-memory fonts, then the `--font` override, then a system font
/// covering the run's text. The first candidate that parses and covers at
/// least one of the run's characters wins; `None` sends the run to the
/// built-in stroke font.
fn resolve_font(g: &GlyphRun, scene: &Scene, cli_font: Option<&Path>) -> Option<FontSrc> {
    let mut candidates: Vec<FontSrc> = Vec::new();
    if !g.font_path.as_os_str().is_empty() && g.font_path.is_file() {
        candidates.push(FontSrc::Path(g.font_path.clone()));
    }
    if let Some((_, bytes)) = scene
        .fonts
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(&g.font))
    {
        candidates.push(FontSrc::Bytes(bytes.to_vec()));
    }
    if let Some(p) = cli_font {
        candidates.push(FontSrc::Path(p.to_path_buf()));
    }
    for p in system_ttf_candidates() {
        candidates.push(FontSrc::Path(p));
    }
    candidates.into_iter().find(|src| usable(src, &g.text))
}

/// System TrueType fonts likely to cover a broad Unicode range.
fn system_ttf_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        let win = std::env::var_os("WINDIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        for f in ["arial.ttf", "segoeui.ttf", "calibri.ttf", "times.ttf", "tahoma.ttf"] {
            candidates.push(win.join("Fonts").join(f));
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    for f in [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
    ] {
        candidates.push(PathBuf::from(f));
    }
    #[cfg(target_os = "macos")]
    for f in [
        "/Library/Fonts/Arial.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ] {
        candidates.push(PathBuf::from(f));
    }
    candidates
}

/// The font parses as TrueType and maps at least one used character.
fn usable(src: &FontSrc, text: &str) -> bool {
    let bytes = match src {
        FontSrc::Path(p) => match std::fs::read(p) {
            Ok(b) => b,
            Err(_) => return false,
        },
        FontSrc::Bytes(b) => b.clone(),
    };
    let Ok(face) = ttf_parser::Face::parse(&bytes, 0) else {
        return false;
    };
    if face.tables().glyf.is_none() {
        return false; // CFF-only: the embedder needs TrueType outlines
    }
    text.chars().any(|c| face.glyph_index(c).is_some())
}
