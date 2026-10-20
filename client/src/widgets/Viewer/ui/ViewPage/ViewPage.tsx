import type { PDFPageProxy } from 'pdfjs-dist';
import { useContext, useEffect, useRef } from 'react';

import { ViewerContext } from '../../model/context/viewerContext';
import type { Drawing } from '../../model/types/Drawings';
import { classNames } from '../../utils/classNames';
import { normalizeCoordinatesToZeroRotation } from '../../utils/rotationUtils';
import { useDragDetection } from './hooks/useDragDetection';
import { usePageCanvasRender } from './hooks/usePageCanvasRender';
import { usePageVisibility } from './hooks/usePageVisibility';
import { PageLayers } from './PageLayers';
import { findDrawingAt } from './utils/drawingHitTest';

import classes from './ViewPage.module.scss';

// Page component for rendering a single PDF page
interface ViewPageProps {
  className?: string;
  drawings: Drawing[];
  id: string;
  mobile: boolean;
  onBecameVisible?: (pageNumber: number) => void;
  onDrawingClicked?: (id: string) => void;
  onDrawingCreated: (drawing: Omit<Drawing, 'id'>) => void;
  page: PDFPageProxy;
  pageNumber: number;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
  selectedPage: number; // current selected page from parent
}

export const ViewPage = (props: ViewPageProps) => {
  const {
    page,
    pageNumber,
    id,
    className,
    drawings,
    onDrawingCreated,
    onBecameVisible,
    onDrawingClicked,
    selectedPage,
    mobile,
    scrollContainerRef,
  } = props;
  const { state } = useContext(ViewerContext);
  const { drawingMode, pageRotations, scale, currentDrawingPage, isPinchZooming, isWheelZooming, currentPage } = state;

  const pageRef = useRef<HTMLDivElement>(null);

  // Get the rotation angle for this page
  const rotation = pageRotations[pageNumber] || 0;

  const { containerRef, inView, isCentered } = usePageVisibility({ pageNumber, scrollContainerRef });
  const { canvasRef, canvasWrapperRef, viewport, hasRendered, pageWidth, pageHeight } = usePageCanvasRender({
    inView,
    isPinchZooming,
    isWheelZooming,
    page,
    pageNumber,
    rotation,
    scale,
    selectedPage,
  });
  const { isDraggingRef, handleMouseDown } = useDragDetection({ drawingMode });

  // Track when page becomes both visible and rendered
  useEffect(() => {
    // Only notify if page is centered AND has rendered its content
    if (isCentered && hasRendered && onBecameVisible) {
      onBecameVisible(pageNumber);
    }
  }, [isCentered, hasRendered, pageNumber, onBecameVisible]);

  // Function to handle canvas click
  const handleDrawingClick = (event: React.MouseEvent<HTMLDivElement>) => {
    // Only proceed if drawing mode is 'none' and canvas ref is available
    if (drawingMode !== 'none' || !canvasRef.current || !onDrawingClicked || isDraggingRef.current) return;

    // Skip if no onDrawingClicked handler is provided
    if (!onDrawingClicked) return;

    // If a drag was detected, don't process the click
    if (isDraggingRef.current) {
      return;
    }

    // Get canvas position and dimensions
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();

    // Calculate click position relative to canvas
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    // Normalize coordinates to account for rotation and scale
    const normalizedPoint = normalizeCoordinatesToZeroRotation(
      { x, y },
      canvas.offsetWidth,
      canvas.offsetHeight,
      scale,
      rotation,
    );

    const hitDrawing = findDrawingAt(normalizedPoint, drawings, pageNumber);
    if (hitDrawing?.id) {
      onDrawingClicked(hitDrawing.id);
      // Stop event propagation to prevent interference with drag-to-scroll
      event.stopPropagation();
    }
  };

  const handleDrawingCreated = (drawing: Omit<Drawing, 'id'>) => {
    // Call the parent's onDrawingCreated with the enhanced drawing
    if (onDrawingCreated) {
      // Use a type assertion to handle the Drawing union type
      onDrawingCreated(drawing);
    }
  };

  return (
    <div className={classNames(classes.pageContainer, {}, [className])} data-page-number={pageNumber} id={id} ref={containerRef}>
      <div
        className={classes.page}
        ref={pageRef}
        style={{
          // Ensure the page container adapts to rotation
          ...(rotation === 90 || rotation === 270
            ? {
                width: 'auto',
                height: 'auto',
              }
            : {}),
        }}>
        <div
          className={classes.canvasWrapper}
          onClick={handleDrawingClick}
          onMouseDown={handleMouseDown}
          ref={canvasWrapperRef}
          style={{
            // Layout size is a pure function of scale+rotation, applied at
            // commit time — the canvas bitmap (width/height: 100%) CSS-stretches
            // until the async page.render() catches up
            width: pageWidth,
            height: pageHeight,
          }}>
          <canvas className={classes.pageCanvas} ref={canvasRef} />

          <PageLayers
            currentDrawingPage={currentDrawingPage}
            currentPage={currentPage}
            drawingMode={drawingMode}
            drawings={drawings}
            mobile={mobile}
            onDrawingCreated={handleDrawingCreated}
            page={page}
            pageNumber={pageNumber}
            pdfCanvasRef={canvasRef}
            rotation={rotation}
            scale={scale}
            viewport={viewport}
          />
        </div>
      </div>
    </div>
  );
};
