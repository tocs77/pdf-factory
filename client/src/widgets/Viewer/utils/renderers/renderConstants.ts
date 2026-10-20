// Stroke widths are stored in document units (screen px / scale at creation).
// Multiply by this fixed reference scale so annotation strokes keep a
// constant on-screen thickness instead of growing and shrinking while
// zooming. 1 = the scale-1 document width (thinner than the old default).
export const STROKE_REFERENCE_SCALE = 1;
