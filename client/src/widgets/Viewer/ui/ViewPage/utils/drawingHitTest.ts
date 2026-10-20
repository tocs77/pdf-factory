import type { Drawing } from '../../../model/types/Drawings';

interface NormalizedPoint {
  x: number;
  y: number;
}

/**
 * Finds a drawing whose bounding box contains the given point.
 * The point must be normalized to scale 1 and 0 degrees rotation.
 */
export const findDrawingAt = (point: NormalizedPoint, drawings: Drawing[], pageNumber: number): Drawing | null => {
  // Check if click is inside any drawing's bounding box
  for (const drawing of drawings) {
    if (drawing.boundingBox && drawing.pageNumber === pageNumber) {
      const { left, right, top, bottom } = drawing.boundingBox;

      // Compare with normalized coordinates
      if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
        return drawing;
      }
    }
  }

  return null;
};
