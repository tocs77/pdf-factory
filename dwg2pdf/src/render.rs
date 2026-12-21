//! CadDocument → flat 2D primitives via acadrust's display compiler.
//!
//! [`codec::render::compile`] resolves layers, colors, lineweights, linetype
//! dashes, hatch patterns, block expansion (dimensions, tables, multileaders),
//! SHX/stroke text, proxy graphics, raster images and layout viewports into a
//! camera-independent [`Scene`]. This module flattens that scene into the
//! [`Prim`]s the PDF backend draws, keeping each primitive's emission `order`
//! so wipeouts and draw order survive the trip to paper.

use std::path::{Path, PathBuf};

use codec::objects::ObjectType;
use codec::render::{self, CompileOptions, DisplaySpace, GlyphRun, Scene};
use codec::types::Vector3;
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
) -> Rendered {
    let space = match layout {
        None => DisplaySpace::Model,
        Some(name) => DisplaySpace::Layout(resolve_layout_name(doc, name)),
    };
    let mut font_dirs = font_dirs(cli_font);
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
    let options = CompileOptions {
        font_dirs: font_dirs.clone(),
        font_files,
        resource_dirs: Vec::new(),
        space,
        // Print semantics: non-plottable layers and Defpoints stay out.
        skip_non_plot_layers: true,
        ..CompileOptions::default()
    };
    let scene = render::compile(doc, &options);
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

/// Directories the compiler searches for SHX/TTF files named by text styles.
fn font_dirs(cli_font: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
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
