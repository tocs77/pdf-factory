// Base interface for common drawing properties
export interface BaseDrawing {
  // Bounding box coordinates for the drawing - normalized to scale=1
  boundingBox: {
    top: number;
    left: number;
    right: number;
    bottom: number;
  };
  id: string;
  image?: string; // Store base64 image of the drawing area
  pageNumber: number;
}

// Common style properties for drawings
export interface DrawingStyle {
  opacity?: number; // Opacity value from 0 to 1, defaults to 1 if not specified
  strokeColor: string;
  strokeWidth: number;
}

export interface Ruler {
  angle: number;
  color: string;
  distance: number;
  endPoint: { x: number; y: number };
  startPoint: { x: number; y: number };
}

export interface DrawingPath extends BaseDrawing {
  /**
   * Optional per-path style overrides. Allows different colors and line widths for each path.
   * Index corresponds to the path index in the paths array.
   */
  pathStyles?: DrawingStyle[];
  /**
   * Array of paths where each path is an array of points representing a single drawing stroke.
   * All coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  paths: Array<{ x: number; y: number }[]>;
  /**
   * Style properties for the entire drawing (used as default)
   */
  style: DrawingStyle;
  type: 'freehand';
}

export interface Rectangle extends BaseDrawing {
  /**
   * End point (bottom-right) of the rectangle
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  endPoint: { x: number; y: number };
  /**
   * Start point (top-left) of the rectangle
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  startPoint: { x: number; y: number };
  /**
   * Style properties for the rectangle
   */
  style: DrawingStyle;
  type: 'rectangle';
}

export interface ExtensionLine extends BaseDrawing {
  /**
   * Position of the bend point for the arrow
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  bendPoint?: { x: number; y: number };
  /**
   * Color of the extension line
   */
  color: string;
  /**
   * Position of the extension line target (arrow end point) on the page
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  position: { x: number; y: number };
  /**
   * Text content of the extension line
   */
  text: string;
  type: 'extensionLine';
}

export interface Line extends BaseDrawing {
  /**
   * Optional per-line style overrides. Allows different colors and line widths for each line.
   * Index corresponds to the line index in the lines array.
   */
  lineStyles?: DrawingStyle[];
  /**
   * Array of lines, each with a start and end point
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  lines: Array<{
    startPoint: { x: number; y: number };
    endPoint: { x: number; y: number };
  }>;
  /**
   * Style properties for the entire line drawing (used as default)
   */
  style: DrawingStyle;
  type: 'line';
}

export interface DrawArea extends BaseDrawing {
  endPoint: { x: number; y: number };
  /**
   * Bounding rectangle of the drawn area
   * Start point (top-left) and end point (bottom-right)
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  startPoint: { x: number; y: number };
  /**
   * Style properties for the draw area
   */
  style: DrawingStyle;
  type: 'drawArea';
}

export interface TextUnderline extends BaseDrawing {
  /**
   * Array of line segments for underlining text
   * Each segment represents a line of text to be underlined
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  lines: { start: { x: number; y: number }; end: { x: number; y: number } }[];
  /**
   * Style properties for the text underline
   */
  style: DrawingStyle;
  text?: string; // The text that was underlined (optional)
  type: 'textUnderline';
}

export interface TextCrossedOut extends BaseDrawing {
  /**
   * Array of line segments for crossing out text (strikethrough)
   * Each segment represents a line of text to have a line drawn through its center
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  lines: { start: { x: number; y: number }; end: { x: number; y: number } }[];
  /**
   * Style properties for the text cross-out
   */
  style: DrawingStyle;
  text?: string; // The text that was crossed out (optional)
  type: 'textCrossedOut';
}

export interface TextHighlight extends BaseDrawing {
  /**
   * Optional opacity for the highlight (0-1)
   */
  opacity?: number;
  /**
   * Array of rectangles for highlighting text
   * Each rectangle covers a section of text to be highlighted
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  rects: Array<{ x: number; y: number; width: number; height: number }>;
  /**
   * Style properties for the text highlight
   */
  style: DrawingStyle;
  text?: string; // The text that was highlighted (optional)
  type: 'textHighlight';
}

export interface TextArea extends BaseDrawing {
  /**
   * End point (bottom-right) of the text area rectangle
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  endPoint: { x: number; y: number };
  /**
   * Font size for the text (in pixels at scale=1)
   */
  fontSize?: number;
  /**
   * Start point (top-left) of the text area rectangle
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  startPoint: { x: number; y: number };
  /**
   * Style properties for the text area
   */
  style: DrawingStyle;
  /**
   * Text content within the area
   */
  text: string;
  type: 'textArea';
}

export interface RectSelection extends BaseDrawing {
  endPoint: { x: number; y: number };
  startPoint: { x: number; y: number };
  style: DrawingStyle;
  type: 'rectSelection';
}

export interface PinSelection extends BaseDrawing {
  /**
   * Color of the pin (optional)
   */
  color?: string;
  /**
   * Position of the pin
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  position: { x: number; y: number };
  type: 'pinSelection';
}

export interface DrawingMisc extends BaseDrawing {
  extensionLines: ExtensionLine[];
  images: ImageAnnotation[];
  lines: Line[];
  pathes: DrawingPath[];
  rectangles: Rectangle[];
  rulers: Rulers[];
  textAreas: TextArea[];
  type: 'misc';
}

export interface ImageAnnotation extends BaseDrawing {
  /**
   * End point (bottom-right) of the image area
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  endPoint: { x: number; y: number };
  /**
   * Start point (top-left) of the image area
   * Coordinates are normalized to scale=1 for consistent rendering across different zoom levels.
   */
  startPoint: { x: number; y: number };
  type: 'image';
}

export interface Rulers extends BaseDrawing {
  pixelsPerUnit: number;
  rulers: Ruler[];
  type: 'rulers';
  units: string;
}

// Union type for all drawings
export type Drawing =
  | DrawingPath
  | Rectangle
  | ExtensionLine
  | Line
  | DrawArea
  | TextUnderline
  | TextCrossedOut
  | TextHighlight
  | TextArea
  | DrawingMisc
  | RectSelection
  | PinSelection
  | ImageAnnotation
  | Rulers;
