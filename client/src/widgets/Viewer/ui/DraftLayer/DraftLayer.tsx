import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import { ViewerContext } from '../../model/context/viewerContext';
import type { Drawing, DrawingMisc } from '../../model/types/Drawings';
import { captureDrawingImage } from '../../utils/captureDrawingImage';
import { transformCoordinates } from '../../utils/rotationUtils';
import CompleteDrawings from '../CompleteDrawings/CompleteDrawings';
import DrawRect from '../DrawRect/DrawRect';
import { ExtensionLineDrawingComponent } from '../ExtensionLineDrawingComponent/ExtensionLineDrawingComponent';
import { FreeHandLayer } from '../FreeHandLayer/FreeHandLayer';
import { ImageLayer } from '../ImageLayer/ImageLayer';
import { LineDrawingLayer } from '../LineDrawingLayer/LineDrawingLayer';
import { RulerDrawingLayer } from '../RulerDrawingLayer/RulerDrawingLayer';
import TextAreaDrawingLayer from '../TextAreaDrawingLayer/TextAreaDrawingLayer';

interface DraftLayerProps {
  onDrawingCreated: (drawing: Omit<Drawing, 'id'>) => void;
  pageNumber: number;
  pdfCanvasRef?: React.RefObject<HTMLCanvasElement>; // Reference to the PDF canvas
}

export const DraftLayer = (props: DraftLayerProps) => {
  const { pageNumber, onDrawingCreated, pdfCanvasRef } = props;
  const completeDrawingsCanvasRef = useRef<HTMLCanvasElement>(null); // Ref for CompleteDrawings canvas
  const { state, dispatch } = useContext(ViewerContext);
  const { drawingMode, currentDrawingPage, requestFinishDrawing, requestCancelDrawing } = state;

  const [draftDrawing, setDraftDrawing] = useState<DrawingMisc>({
    id: '',
    type: 'misc',
    pathes: [],
    rectangles: [],
    extensionLines: [],
    lines: [],
    textAreas: [],
    images: [],
    rulers: [],
    pageNumber: pageNumber,
    boundingBox: { left: 0, top: 0, right: 0, bottom: 0 },
  });

  // Helper to update normalized bounding box from another bounding box
  const updateBoundsFromBox = useCallback(
    (
      targetBounds: { minX: number; minY: number; maxX: number; maxY: number },
      sourceBox: { left: number; top: number; right: number; bottom: number } | undefined,
    ) => {
      if (!sourceBox) return; // Skip if the drawing doesn't have a bounding box
      targetBounds.minX = Math.min(targetBounds.minX, sourceBox.left);
      targetBounds.minY = Math.min(targetBounds.minY, sourceBox.top);
      targetBounds.maxX = Math.max(targetBounds.maxX, sourceBox.right);
      targetBounds.maxY = Math.max(targetBounds.maxY, sourceBox.bottom);
    },
    [],
  );

  const handleCancel = useCallback(() => {
    // Reset state with boundingBox
    dispatch({ type: 'setCurrentDrawingPage', payload: -1 });
    setDraftDrawing({
      id: '',
      type: 'misc',
      pathes: [],
      rectangles: [],
      extensionLines: [],
      lines: [],
      textAreas: [],
      images: [],
      rulers: [],
      pageNumber: pageNumber,
      boundingBox: { left: 0, top: 0, right: 0, bottom: 0 },
    });
  }, [dispatch, pageNumber]);

  const handleCancelRef = useRef(handleCancel);
  useEffect(() => {
    handleCancelRef.current = handleCancel;
  }, [handleCancel]);

  const createDraftDrawing = useCallback(() => {
    const drawingsCanvas = completeDrawingsCanvasRef.current;
    const pdfCanvas = pdfCanvasRef?.current;
    if (!drawingsCanvas || !pdfCanvas) {
      console.error('Cannot capture image: Missing PDF or Drawings canvas ref');
      // Still create the drawing object without image/bounds if canvases missing
      const drawing: DrawingMisc = {
        id: '',
        type: 'misc',
        pageNumber: pageNumber,
        pathes: draftDrawing.pathes,
        rectangles: draftDrawing.rectangles,
        extensionLines: draftDrawing.extensionLines,
        lines: draftDrawing.lines,
        textAreas: draftDrawing.textAreas,
        images: draftDrawing.images,
        rulers: draftDrawing.rulers,
        image: '',
        boundingBox: { left: 0, top: 0, right: 0, bottom: 0 }, // Default empty bounds
      };
      onDrawingCreated(drawing);
      return;
    }

    // Calculate combined bounding box using existing NORMALIZED bounding boxes
    const combinedNormalizedBounds = {
      minX: Number.MAX_VALUE,
      minY: Number.MAX_VALUE,
      maxX: 0,
      maxY: 0,
    };

    // Iterate through all drawings and combine their bounding boxes
    draftDrawing.pathes.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });
    draftDrawing.rectangles.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });
    draftDrawing.extensionLines.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });
    draftDrawing.lines.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });
    draftDrawing.textAreas.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });
    draftDrawing.images.forEach((drawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, drawing.boundingBox);
    });

    // Add rulers to bounding box calculation - use the bounding box from the rulers drawing
    draftDrawing.rulers.forEach((rulersDrawing) => {
      updateBoundsFromBox(combinedNormalizedBounds, rulersDrawing.boundingBox);
    });

    // Create the final bounding box for the DrawingMisc object
    const finalMiscBoundingBox = {
      left: combinedNormalizedBounds.minX === Number.MAX_VALUE ? 0 : combinedNormalizedBounds.minX,
      top: combinedNormalizedBounds.minY === Number.MAX_VALUE ? 0 : combinedNormalizedBounds.minY,
      right: combinedNormalizedBounds.maxX,
      bottom: combinedNormalizedBounds.maxY,
    };

    // Transform the combined NORMALIZED min/max points to screen coordinates for image capture
    const currentScale = state.scale;
    const currentRotation = state.pageRotations[pageNumber] || 0;

    // Get CSS dimensions (logical dimensions) from canvas style
    // pdfCanvas.width/height are actual pixel dimensions (including pixelRatio)
    // We need CSS dimensions for transformCoordinates
    const cssWidth = Number.parseInt(pdfCanvas.style.width) || pdfCanvas.width;
    const cssHeight = Number.parseInt(pdfCanvas.style.height) || pdfCanvas.height;

    // Calculate actual pixelRatio used (may be reduced for mobile)
    const actualPixelRatio = pdfCanvas.width / cssWidth;

    const { x: screenMinX, y: screenMinY } = transformCoordinates(
      finalMiscBoundingBox.left, // Use calculated final bounds
      finalMiscBoundingBox.top,
      cssWidth,
      cssHeight,
      currentScale,
      currentRotation,
    );
    const { x: screenMaxX, y: screenMaxY } = transformCoordinates(
      finalMiscBoundingBox.right,
      finalMiscBoundingBox.bottom,
      cssWidth,
      cssHeight,
      currentScale,
      currentRotation,
    );

    // Add padding and calculate the final screen bounding box for capture
    // Convert CSS coordinates to actual pixel coordinates
    const padding = 10;
    const pixelPadding = padding * actualPixelRatio;
    const pixelMinX = screenMinX * actualPixelRatio;
    const pixelMinY = screenMinY * actualPixelRatio;
    const pixelMaxX = screenMaxX * actualPixelRatio;
    const pixelMaxY = screenMaxY * actualPixelRatio;

    const finalCaptureBounds = {
      left: Math.max(0, Math.min(pixelMinX, pixelMaxX) - pixelPadding),
      top: Math.max(0, Math.min(pixelMinY, pixelMaxY) - pixelPadding),
      width: 0,
      height: 0,
    };
    finalCaptureBounds.width = Math.min(
      pdfCanvas.width - finalCaptureBounds.left,
      Math.abs(pixelMaxX - pixelMinX) + pixelPadding * 2,
    );
    finalCaptureBounds.height = Math.min(
      pdfCanvas.height - finalCaptureBounds.top,
      Math.abs(pixelMaxY - pixelMinY) + pixelPadding * 2,
    );

    let image = '';
    if (finalCaptureBounds.width > 0 && finalCaptureBounds.height > 0) {
      image = captureDrawingImage(
        pdfCanvasRef?.current || null,
        completeDrawingsCanvasRef.current || null,
        finalCaptureBounds, // Use capture bounds
        true,
      );
    }

    const drawing: DrawingMisc = {
      id: '',
      type: 'misc',
      pageNumber: pageNumber,
      pathes: draftDrawing.pathes,
      rectangles: draftDrawing.rectangles,
      extensionLines: draftDrawing.extensionLines,
      lines: draftDrawing.lines,
      textAreas: draftDrawing.textAreas,
      images: draftDrawing.images,
      rulers: draftDrawing.rulers,
      image: image,
      boundingBox: finalMiscBoundingBox, // Add the calculated combined bounds
    };
    onDrawingCreated(drawing);
  }, [draftDrawing, pageNumber, pdfCanvasRef, state.scale, state.pageRotations, onDrawingCreated, updateBoundsFromBox]);

  const handleFinish = useCallback(() => {
    const hasDrawing =
      draftDrawing.pathes.length > 0 ||
      draftDrawing.rectangles.length > 0 ||
      draftDrawing.extensionLines.length > 0 ||
      draftDrawing.lines.length > 0 ||
      draftDrawing.textAreas.length > 0 ||
      draftDrawing.images.length > 0 ||
      draftDrawing.rulers.length > 0;

    if (hasDrawing) {
      createDraftDrawing();
    }

    dispatch({ type: 'setCurrentDrawingPage', payload: 0 }); // allow drawing on all pages
    // Optionally clear the draft state
    setDraftDrawing({
      id: '',
      type: 'misc',
      pathes: [],
      rectangles: [],
      extensionLines: [],
      lines: [],
      textAreas: [],
      images: [],
      rulers: [],
      pageNumber: pageNumber,
      boundingBox: { left: 0, top: 0, right: 0, bottom: 0 },
    });
  }, [draftDrawing, createDraftDrawing, dispatch, pageNumber]);

  // Handle finish and cancel drawing requests
  useEffect(() => {
    if (requestFinishDrawing && (currentDrawingPage === pageNumber || currentDrawingPage === 0)) {
      handleFinish();
    }
  }, [requestFinishDrawing, currentDrawingPage, pageNumber, handleFinish]);

  useEffect(() => {
    if (requestCancelDrawing && (currentDrawingPage === pageNumber || currentDrawingPage === 0)) {
      handleCancelRef.current();
    }
  }, [requestCancelDrawing, currentDrawingPage, pageNumber]);

  const handleDrawingAdded = (drawing: Drawing) => {
    switch (drawing.type) {
      case 'freehand':
        setDraftDrawing((prev) => ({ ...prev, pathes: [...prev.pathes, drawing] }));
        break;
      case 'rectangle':
        setDraftDrawing((prev) => ({ ...prev, rectangles: [...prev.rectangles, drawing] }));
        break;
      case 'extensionLine':
        setDraftDrawing((prev) => ({ ...prev, extensionLines: [...prev.extensionLines, drawing] }));
        break;
      case 'line':
        setDraftDrawing((prev) => ({ ...prev, lines: [...prev.lines, drawing] }));
        break;
      case 'textArea':
        setDraftDrawing((prev) => ({ ...prev, textAreas: [...prev.textAreas, drawing] }));
        break;
      case 'image':
        setDraftDrawing((prev) => ({ ...prev, images: [...prev.images, drawing] }));
        break;
      case 'rulers':
        setDraftDrawing((prev) => ({ ...prev, rulers: [...prev.rulers, drawing] }));
        break;
      default:
        break;
    }
    dispatch({ type: 'setCurrentDrawingPage', payload: pageNumber });
  };

  return (
    <>
      {drawingMode === 'freehand' && (
        <FreeHandLayer draftMode onDrawingCreated={handleDrawingAdded} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {drawingMode === 'rectangle' && (
        <DrawRect draftMode onDrawingCreated={handleDrawingAdded} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {drawingMode === 'extensionLine' && (
        <ExtensionLineDrawingComponent
          draftMode
          onDrawingCreated={handleDrawingAdded}
          pageNumber={pageNumber}
          pdfCanvasRef={pdfCanvasRef}
        />
      )}
      {drawingMode === 'line' && (
        <LineDrawingLayer draftMode onDrawingCreated={handleDrawingAdded} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {drawingMode === 'textArea' && (
        <TextAreaDrawingLayer
          draftMode
          onDrawingCreated={handleDrawingAdded}
          pageNumber={pageNumber}
          pdfCanvasRef={pdfCanvasRef}
        />
      )}
      {drawingMode === 'image' && (
        <ImageLayer draftMode onDrawingCreated={handleDrawingAdded} pageNumber={pageNumber} pdfCanvasRef={pdfCanvasRef} />
      )}
      {drawingMode === 'ruler' && (
        <RulerDrawingLayer
          enableSnapPoints={false}
          onDrawingCreated={handleDrawingAdded}
          pageNumber={pageNumber}
          pdfCanvasRef={pdfCanvasRef}
        />
      )}
      <CompleteDrawings drawings={[draftDrawing]} pageNumber={pageNumber} ref={completeDrawingsCanvasRef} />
    </>
  );
};
