import type { PDFPageProxy } from 'pdfjs-dist';

import type { Drawing } from '../../model/types/Drawings';
import type { DrawingMode } from '../../model/types/viewerSchema';
import CompleteDrawings from '../CompleteDrawings/CompleteDrawings';
import { DraftLayer } from '../DraftLayer/DraftLayer';
import { DrawAreaLayer } from '../DrawAreaLayer/DrawAreaLayer';
import PinSelectionDrawingComponent from '../PinSelectionDrawingComponent/PinSelectionDrawingComponent';
import RectSelectionDrawingComponent from '../RectSelectionDrawingComponent/RectSelectionDrawingComponent';
import { TextLayer } from '../TextLayer/TextLayer';
import { ZoomAreaLayer } from '../ZoomAreaLayer/ZoomAreaLayer';

interface PageLayersProps {
  currentDrawingPage: number;
  currentPage: number;
  drawingMode: DrawingMode;
  drawings: Drawing[];
  mobile: boolean;
  onDrawingCreated: (drawing: Omit<Drawing, 'id'>) => void;
  page: PDFPageProxy;
  pageNumber: number;
  pdfCanvasRef: React.RefObject<HTMLCanvasElement>;
  rotation: number;
  scale: number;
  viewport: any;
}

// Drawing/text/zoom-area layers block for a single page
export const PageLayers = (props: PageLayersProps) => {
  const {
    drawingMode,
    currentDrawingPage,
    currentPage,
    viewport,
    mobile,
    onDrawingCreated,
    page,
    pageNumber,
    pdfCanvasRef,
    rotation,
    scale,
    drawings,
  } = props;

  // Helper function to check if drawing layers should be rendered for this page
  const shouldRenderDrawingLayers = (): boolean => {
    // If currentDrawingPage is set (not 0 or -1), use existing logic
    if (currentDrawingPage !== 0 && currentDrawingPage !== -1) {
      return currentDrawingPage === pageNumber;
    }
    // If no currentDrawingPage, only render for current page ± 3 pages
    const pageDiff = Math.abs(pageNumber - currentPage);
    return pageDiff <= 3;
  };

  return (
    <>
      {/* Text Layer - only render when text tool is selected */}
      {(drawingMode === 'textUnderline' || drawingMode === 'textCrossedOut' || drawingMode === 'textHighlight') && viewport && (
        <TextLayer
          mobile={mobile}
          onDrawingCreated={onDrawingCreated}
          page={page}
          pageNumber={pageNumber}
          pdfCanvasRef={pdfCanvasRef}
          rotation={rotation}
          scale={scale}
          viewport={viewport}
        />
      )}

      {/* Drawing components - only render when respective tool is selected */}
      {shouldRenderDrawingLayers() && (
        <DraftLayer onDrawingCreated={onDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {shouldRenderDrawingLayers() && drawingMode === 'drawArea' && (
        <DrawAreaLayer onDrawingCreated={onDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {/* Add rectSelection Layer */}
      {shouldRenderDrawingLayers() && drawingMode === 'rectSelection' && (
        <RectSelectionDrawingComponent onDrawingCreated={onDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}

      {/* Add pinSelection Layer */}
      {shouldRenderDrawingLayers() && drawingMode === 'pinSelection' && (
        <PinSelectionDrawingComponent onDrawingCreated={onDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}

      {/* Add zoomArea Layer */}
      {drawingMode === 'zoomArea' &&
        (currentDrawingPage === 0 || currentDrawingPage === -1 || currentDrawingPage === pageNumber) && (
          <ZoomAreaLayer pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
        )}

      <CompleteDrawings drawings={drawings} pageNumber={pageNumber} />
    </>
  );
};
