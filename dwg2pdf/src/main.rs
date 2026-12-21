//! dwg2pdf — standalone DWG/DXF → PDF converter.
//!
//!   dwg2pdf in.dwg out.pdf
//!   dwg2pdf in.dxf out.pdf --paper a3 --landscape --font C:\Windows\Fonts\arial.ttf
//!
//! DWG is parsed by acadrust (the renamed opencadcodec — the reader
//! OpenCADStudio uses), compiled to a display scene by acadrust's `render`
//! feature (linetype dashes, hatch patterns, SHX/stroke text, proxy graphics,
//! raster images, layout viewports), and written as a vector PDF by `pdf`.

mod pdf;
mod render;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::Parser;
use codec::{CadDocument, DwgReader, DxfReader};

#[derive(Parser)]
#[command(
    name = "dwg2pdf",
    version,
    about = "Convert DWG/DXF drawings to PDF (vector, model space by default)"
)]
struct Cli {
    /// Input drawing (.dwg or .dxf).
    input: PathBuf,
    /// Output PDF path.
    output: PathBuf,
    /// Paper size: extents (drawing bounds, 1 unit = 1 mm) or a fixed sheet.
    #[arg(long, default_value = "extents",
          value_parser = ["extents", "a0", "a1", "a2", "a3", "a4", "a5", "letter", "legal"])]
    paper: String,
    /// Rotate fixed sheets 90° (ignored for --paper extents).
    #[arg(long)]
    landscape: bool,
    /// Page margin in millimetres.
    #[arg(long, default_value_t = 10.0)]
    margin: f64,
    /// Print scale as a ratio (e.g. "1:100", "200", "2:1"). With a fixed
    /// --paper the drawing is tiled across as many sheets as it needs at
    /// that scale; with --paper extents it rescales the single page.
    /// Without it, a fixed sheet fits the whole drawing on one page.
    #[arg(long, value_name = "1:N")]
    scale: Option<String>,
    /// Overlap between neighbouring tiled sheets, in millimetres.
    #[arg(long, default_value_t = 0.0)]
    overlap: f64,
    /// Split the drawing into an exact C×R grid of sheets (e.g. "4x3"),
    /// all at the same auto-fit scale. Alternative to --scale; requires
    /// a fixed --paper size.
    #[arg(long, value_name = "CxR")]
    grid: Option<String>,
    /// Detect separate drawings in model space and put each on its own
    /// sheet(s), instead of tiling the whole extent. With --scale, an
    /// oversized drawing still tiles at that scale; without it each
    /// drawing is fitted to the sheet.
    #[arg(long)]
    split: bool,
    /// Cluster tolerance for --split, in drawing units: geometry this far
    /// apart still counts as one drawing (labels sticking out of frames).
    #[arg(long, default_value_t = 0.0)]
    gap: f64,
    /// Layout name to render instead of model space (e.g. "Layout1"), or a
    /// block-record name like "*Paper_Space".
    #[arg(long)]
    layout: Option<String>,
    /// Extra TrueType font: its directory is searched for the styles' font
    /// files, and it substitutes glyph runs whose own font is missing.
    #[arg(long)]
    font: Option<PathBuf>,
    /// Directory with font files (SHX/TTF/OTF) searched for the names the
    /// text styles request — before --font's directory and the system font
    /// dirs. Repeatable.
    #[arg(long, value_name = "DIR")]
    font_dir: Vec<PathBuf>,
    /// Print per-entity-type skip statistics.
    #[arg(short, long)]
    verbose: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let doc = match load(&cli.input) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("dwg2pdf: cannot read {}: {e}", cli.input.display());
            return ExitCode::from(1);
        }
    };
    let paper = match pdf::parse_paper(&cli.paper, cli.landscape) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("dwg2pdf: {e}");
            return ExitCode::from(2);
        }
    };
    let rendered = render::render_document(
        &doc,
        cli.layout.as_deref(),
        cli.font.as_deref(),
        &cli.font_dir,
    );
    if cli.verbose {
        let stats = &rendered.stats;
        eprintln!("dwg2pdf: {} primitives", rendered.prims.len());
        for (name, count) in &stats.skipped {
            eprintln!("dwg2pdf: skipped {count}× {name}");
        }
        for (reason, count) in &stats.reasons {
            eprintln!("dwg2pdf:   reason {count}× {reason}");
        }
        for (name, count) in &stats.fallbacks {
            eprintln!("dwg2pdf: fallback {count}× {name}");
        }
        for name in &stats.missing_fonts {
            eprintln!("dwg2pdf: missing font {name}");
        }
    }
    // Print scale: page-mm per drawing unit. --scale is a real-world
    // ratio, so the drawing's $INSUNITS convert units to millimetres;
    // unitless drawings keep the historical 1 unit = 1 mm.
    let scale_mm = match &cli.scale {
        Some(s) => match parse_scale(s) {
            Ok(den) => Some(unit_mm(doc.header.insertion_units) / den),
            Err(e) => {
                eprintln!("dwg2pdf: {e}");
                return ExitCode::from(2);
            }
        },
        None => None,
    };
    let grid = match &cli.grid {
        Some(s) => match parse_grid(s) {
            Ok(g) => Some(g),
            Err(e) => {
                eprintln!("dwg2pdf: {e}");
                return ExitCode::from(2);
            }
        },
        None => None,
    };
    if cli.split && grid.is_some() {
        eprintln!("dwg2pdf: --split and --grid are mutually exclusive");
        return ExitCode::from(2);
    }
    match pdf::write_pdf(
        &rendered,
        &cli.output,
        paper,
        cli.margin.max(0.0),
        scale_mm,
        cli.overlap,
        grid,
        cli.split.then(|| cli.gap.max(0.0)),
    ) {
        Ok(n) => {
            let sheets = if n > 1 { format!(" ({n} sheets)") } else { String::new() };
            println!("{} → {}{sheets}", cli.input.display(), cli.output.display());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("dwg2pdf: {e}");
            ExitCode::from(1)
        }
    }
}

/// Parse `--scale` into a denominator: `200` and `1:200` → 200, `2:1` → 0.5.
fn parse_scale(s: &str) -> Result<f64, String> {
    let t = s.trim();
    let (a, b) = match t.split_once(':') {
        Some((a, b)) => (a.trim().parse::<f64>(), b.trim().parse::<f64>()),
        None => (Ok(1.0), t.parse::<f64>()),
    };
    match (a, b) {
        (Ok(a), Ok(b)) if a > 0.0 && b > 0.0 => Ok(b / a),
        _ => Err(format!(
            "bad --scale {s:?} (use a number like 200 or a ratio like 1:200)"
        )),
    }
}

/// Parse `--grid "4x3"` into (cols, rows).
fn parse_grid(s: &str) -> Result<(u32, u32), String> {
    let t = s.trim().to_ascii_lowercase();
    match t.split_once('x') {
        Some((c, r)) => match (c.trim().parse::<u32>(), r.trim().parse::<u32>()) {
            (Ok(c), Ok(r)) if c > 0 && r > 0 => Ok((c, r)),
            _ => Err(format!("bad --grid {s:?} (use CxR, e.g. 4x3)")),
        },
        None => Err(format!("bad --grid {s:?} (use CxR, e.g. 4x3)")),
    }
}

/// Millimetres per drawing unit for a `$INSUNITS` code; 0 (unitless) and
/// unknown codes are read as millimetres.
fn unit_mm(code: i16) -> f64 {
    match code {
        1 => 25.4,
        2 => 304.8,
        3 => 1_609_344.0,
        4 => 1.0,
        5 => 10.0,
        6 => 1000.0,
        7 => 1_000_000.0,
        8 => 2.54e-5,
        9 => 0.0254,
        10 => 914.4,
        12 => 1e-6,
        13 => 1e-3,
        14 => 100.0,
        15 => 10_000.0,
        16 => 100_000.0,
        21 => 304.800_61,
        22 => 25.400_051,
        23 => 914.401_83,
        24 => 1_609_347.2,
        _ => 1.0,
    }
}

/// Load `.dxf` via DxfReader; anything else is tried as DWG via DwgReader
/// (the reader itself validates the AC#### signature).
fn load(path: &Path) -> Result<CadDocument, String> {
    let is_dxf = path
        .extension()
        .map(|e| e.eq_ignore_ascii_case("dxf"))
        .unwrap_or(false)
        || std::fs::read(path)
            .map(|b| !b.starts_with(b"AC"))
            .unwrap_or(false);
    if is_dxf {
        DxfReader::from_file(path)
            .and_then(|r| r.read())
            .map_err(|e| e.to_string())
    } else {
        let bytes =
            std::fs::read(path).map_err(|e| format!("read failed: {e}"))?;
        let mut reader = DwgReader::from_stream_with_options(
            std::io::Cursor::new(bytes),
            codec::DwgReadOptions::default(),
        );
        reader
            .read_with_stats()
            .map(|outcome| outcome.document)
            .map_err(|e| e.to_string())
    }
}
