import { useRef } from 'react';

const DRAG_THRESHOLD_PX = 5; // Pixels of movement to consider a drag

interface UseDragDetectionProps {
  drawingMode: string;
}

// Tracks mousedown → movement to distinguish clicks from drags
export const useDragDetection = ({ drawingMode }: UseDragDetectionProps) => {
  // Track drag state to prevent drawing clicks after drag
  const isDraggingRef = useRef(false);
  const mouseDownPosRef = useRef({ x: 0, y: 0 });

  // Handle mouse down to detect potential drag operations
  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    // Only track when drawingMode is 'none' (same condition as click handling)
    if (drawingMode !== 'none') return;

    // Store mouse down position
    mouseDownPosRef.current = { x: event.clientX, y: event.clientY };

    // Reset dragging state at the start of a potential new drag
    isDraggingRef.current = false;

    // Add temporary event listeners to track movement
    const handleMouseMove = (moveEvent: MouseEvent) => {
      // Calculate distance moved from mouse down
      const dx = moveEvent.clientX - mouseDownPosRef.current.x;
      const dy = moveEvent.clientY - mouseDownPosRef.current.y;
      const distance = Math.sqrt(dx * dx + dy * dy);

      // If moved more than threshold, consider it a drag
      if (distance > DRAG_THRESHOLD_PX) {
        isDraggingRef.current = true;
      }
    };

    const handleMouseUp = () => {
      // Clean up event listeners
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    // Add listeners to window to catch events outside the element
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  return { handleMouseDown, isDraggingRef };
};
