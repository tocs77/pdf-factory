import type React from 'react';
import { useContext, useEffect, useRef, useState } from 'react';

import { ViewerContext } from '../../model/context/viewerContext';
import type { Drawing, TextArea } from '../../model/types/Drawings';
import { captureDrawingImage } from '../../utils/captureDrawingImage';
import { renderTextArea } from '../../utils/renderers';
import { normalizeCoordinatesToZeroRotation } from '../../utils/rotationUtils';

import classes from './TextAreaDrawingLayer.module.scss';

interface TextAreaDrawingLayerProps {
  draftMode?: boolean;
  onDrawingCreated: (drawing: Drawing) => void;
  pageNumber: number;
  pdfCanvasRef?: React.RefObject<HTMLCanvasElement>;
}

interface Point {
  x: number;
  y: number;
}

interface Rectangle {
  height: number;
  left: number;
  top: number;
  width: number;
}

export const TextAreaDrawingLayer = (props: TextAreaDrawingLayerProps) => {
  const { pageNumber, onDrawingCreated, pdfCanvasRef, draftMode = false } = props;
  const { state } = useContext(ViewerContext);
  const { drawingColor, drawingLineWidth, drawingOpacity, scale, requestFinishDrawing, requestCancelDrawing } = state;
  const rotation = state.pageRotations[pageNumber] || 0;

  // Define constant border width for rectangles
  const RECT_BORDER_WIDTH = 2;

  // Calculate font size based on drawingLineWidth
  const baseFontSize = Math.max(drawingLineWidth * 3, 10); // At least 10px at scale=1

  // Refs
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shadowRectRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textInputContainerRef = useRef<HTMLDivElement>(null);
  const currentResizeDimensionsRef = useRef<{ width: number; height: number } | null>(null);

  // Drawing state
  const [isDrawing, setIsDrawing] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [startPoint, setStartPoint] = useState<Point | null>(null);
  const [endPoint, setEndPoint] = useState<Point | null>(null);

  // Text input state
  const [showTextInput, setShowTextInput] = useState(false);
  const [text, setText] = useState('');

  // Resize state
  const [resizeDimensions, setResizeDimensions] = useState<{
    width: number;
    height: number;
  } | null>(null);

  // Calculate rectangle dimensions from points
  const getRectangleFromPoints = (start: Point, end: Point): Rectangle => {
    const left = Math.min(start.x, end.x);
    const top = Math.min(start.y, end.y);
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);

    return { left, top, width, height };
  };

  // Setup canvas dimensions to match the PDF page
  useEffect(() => {
    if (!canvasRef.current || !pdfCanvasRef?.current) return;

    const canvas = canvasRef.current;
    const pdfCanvas = pdfCanvasRef.current;

    // Match canvas size to PDF canvas
    canvas.width = pdfCanvas.width;
    canvas.height = pdfCanvas.height;

    // Scale context according to device pixel ratio
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const scaleFactor = pdfCanvas.width / pdfCanvas.clientWidth;
      ctx.scale(scaleFactor, scaleFactor);
    }
  }, [pdfCanvasRef]);

  // Get coordinates relative to canvas
  const getCanvasCoordinates = (clientX: number, clientY: number): Point => {
    if (!canvasRef.current) return { x: 0, y: 0 };

    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  };

  // Common logic to start drawing
  const beginDrawing = (clientX: number, clientY: number) => {
    const point = getCanvasCoordinates(clientX, clientY);
    setIsDrawing(true);
    setStartPoint(point);
    setEndPoint(point);
  };

  // Clear the canvas
  const clearCanvas = () => {
    if (!canvasRef.current) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  // Draw rectangle on canvas
  const drawRectangle = () => {
    if (!canvasRef.current || !startPoint || !endPoint) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    clearCanvas();

    // Draw rectangle with constant border width instead of drawingLineWidth
    ctx.strokeStyle = drawingColor;
    ctx.lineWidth = RECT_BORDER_WIDTH; // Use constant border width

    const rect = getRectangleFromPoints(startPoint, endPoint);
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.stroke();
  };

  // Handle starting a new drawing (mouse)
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return; // Only react to left mouse button
    beginDrawing(e.clientX, e.clientY);
  };

  // Handle starting a new drawing (touch)
  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length !== 1) return; // Only single touch
    const touch = e.touches[0];
    beginDrawing(touch.clientX, touch.clientY);
  };

  // Common logic to update drawing
  const updateDrawing = (clientX: number, clientY: number) => {
    if (!isDrawing || !startPoint) return;

    const point = getCanvasCoordinates(clientX, clientY);
    setEndPoint(point);
    drawRectangle();
  };

  // Handle drawing update during mouse move
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    updateDrawing(e.clientX, e.clientY);
  };

  // Handle drawing update during touch move
  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length !== 1) return; // Only single touch
    const touch = e.touches[0];
    updateDrawing(touch.clientX, touch.clientY);
  };

  // Common logic to finish drawing
  const finishDrawing = () => {
    if (!isDrawing || !startPoint || !endPoint) return;
    setIsDrawing(false);

    // Check if rectangle is too small (just a click)
    const rect = getRectangleFromPoints(startPoint, endPoint);
    if (rect.width < 5 || rect.height < 5) {
      resetDrawingState();
      return;
    }

    setShowTextInput(true);
  };

  // Handle completing the initial drawing (mouse)
  const handleMouseUp = () => {
    finishDrawing();
  };

  // Handle completing the initial drawing (touch)
  const handleTouchEnd = (_e: React.TouchEvent<HTMLCanvasElement>) => {
    finishDrawing();
  };

  // Reset drawing state
  const resetDrawingState = () => {
    setStartPoint(null);
    setEndPoint(null);
    setShowTextInput(false);
    setText('');
    setResizeDimensions(null);
    clearCanvas();
  };

  // Handle text input change
  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
  };

  // Finish drawing and create the TextArea object
  const handleFinishDrawing = () => {
    if (!startPoint || !endPoint || !canvasRef.current) return;

    // Apply any resize dimensions
    const finalStartPoint = { ...startPoint };
    const finalEndPoint = { ...endPoint };

    if (resizeDimensions) {
      finalEndPoint.x = finalStartPoint.x + resizeDimensions.width;
      finalEndPoint.y = finalStartPoint.y + resizeDimensions.height;
    }

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Calculate rectangle bounds
    const rect = getRectangleFromPoints(finalStartPoint, finalEndPoint);

    // Clear canvas to remove rectangle outlines
    clearCanvas();

    // Create temporary TextArea for rendering
    const tempTextArea: TextArea = {
      id: '',
      type: 'textArea',
      pageNumber,
      startPoint: {
        x: rect.left,
        y: rect.top,
      },
      endPoint: {
        x: rect.left + rect.width,
        y: rect.top + rect.height,
      },
      text,
      style: {
        strokeColor: drawingColor,
        strokeWidth: RECT_BORDER_WIDTH, // Use constant border width
        opacity: drawingOpacity,
      },
      fontSize: baseFontSize, // Include the font size
      boundingBox: {
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      },
    };

    // Render the text area on canvas
    renderTextArea(
      ctx,
      tempTextArea,
      canvas.width / window.devicePixelRatio,
      canvas.height / window.devicePixelRatio,
      1, // Scale 1 since we're using canvas coordinates
      0, // Rotation 0 since we're using canvas coordinates
    );

    // Add padding to bounding box for image capture
    const padding = 10;
    const boundingBox = {
      left: Math.max(0, rect.left - padding),
      top: Math.max(0, rect.top - padding),
      width: Math.min(canvas.width / window.devicePixelRatio - rect.left + padding, rect.width + padding * 2),
      height: Math.min(canvas.height / window.devicePixelRatio - rect.top + padding, rect.height + padding * 2),
    };

    // Capture image
    let image: string | undefined;
    if (!draftMode) {
      image = captureDrawingImage(
        pdfCanvasRef?.current || null,
        canvas,
        boundingBox,
        true, // Capture both PDF background and drawing
      );
    }

    // Normalize coordinates to scale 1 and 0 degrees rotation
    const canvasWidth = canvas.width / window.devicePixelRatio;
    const canvasHeight = canvas.height / window.devicePixelRatio;

    const normalizedStartPoint = normalizeCoordinatesToZeroRotation(
      { x: rect.left, y: rect.top },
      canvasWidth,
      canvasHeight,
      scale,
      rotation,
    );

    const normalizedEndPoint = normalizeCoordinatesToZeroRotation(
      { x: rect.left + rect.width, y: rect.top + rect.height },
      canvasWidth,
      canvasHeight,
      scale,
      rotation,
    );

    // Create final drawing object
    const drawing: TextArea = {
      id: '',
      type: 'textArea',
      pageNumber,
      startPoint: normalizedStartPoint,
      endPoint: normalizedEndPoint,
      text,
      style: {
        strokeColor: drawingColor,
        strokeWidth: RECT_BORDER_WIDTH / scale, // Store constant border width at scale 1
        opacity: drawingOpacity,
      },
      fontSize: baseFontSize, // Include the font size
      boundingBox: {
        left: normalizedStartPoint.x,
        top: normalizedStartPoint.y,
        right: normalizedEndPoint.x,
        bottom: normalizedEndPoint.y,
      },
      image,
    };

    // Submit drawing and reset state
    onDrawingCreated(drawing);
    resetDrawingState();
  };

  // Focus textarea when it appears
  useEffect(() => {
    if (showTextInput && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [showTextInput]);

  // Handle clicks outside text input (cancel drawing)
  const handleOutsideClick = (e: MouseEvent) => {
    const isOutsideClick =
      showTextInput && textInputContainerRef.current && !textInputContainerRef.current.contains(e.target as Node);

    if (isOutsideClick && !isResizing) {
      resetDrawingState();
    }
  };

  // Add/remove outside click listener
  useEffect(() => {
    if (showTextInput) {
      document.addEventListener('mousedown', handleOutsideClick);
    } else {
      document.removeEventListener('mousedown', handleOutsideClick);
    }

    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [showTextInput, isResizing]);

  // Common logic to start resizing
  const beginResize = () => {
    if (!startPoint || !endPoint || !textInputContainerRef.current) return;

    setIsResizing(true);

    // Get current rectangle dimensions
    const rect = getRectangleFromPoints(startPoint, endPoint);
    currentResizeDimensionsRef.current = { width: rect.width, height: rect.height };

    // Show and position shadow rectangle
    if (shadowRectRef.current) {
      shadowRectRef.current.style.display = 'block';
      shadowRectRef.current.style.left = `${rect.left}px`;
      shadowRectRef.current.style.top = `${rect.top}px`;
      shadowRectRef.current.style.width = `${rect.width}px`;
      shadowRectRef.current.style.height = `${rect.height}px`;
      shadowRectRef.current.style.borderColor = drawingColor;
    }

    // Handler for resizing movement
    const handleResizeMove = (moveEvent: MouseEvent | TouchEvent) => {
      moveEvent.preventDefault();

      if (!shadowRectRef.current || !startPoint) return;

      // Get position from mouse or touch
      const isTouchEvent = 'touches' in moveEvent;
      const currentClientX = isTouchEvent ? moveEvent.touches[0].clientX : moveEvent.clientX;
      const currentClientY = isTouchEvent ? moveEvent.touches[0].clientY : moveEvent.clientY;

      // Get canvas position
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;

      const mouseX = currentClientX - rect.left;
      const mouseY = currentClientY - rect.top;

      // Calculate dimensions from start point
      const left = Math.min(startPoint.x, endPoint!.x);
      const top = Math.min(startPoint.y, endPoint!.y);
      const newWidth = Math.max(mouseX - left, 50);
      const newHeight = Math.max(mouseY - top, 50);

      // Update shadow rectangle
      shadowRectRef.current.style.width = `${newWidth}px`;
      shadowRectRef.current.style.height = `${newHeight}px`;

      // Store dimensions for updates
      const newDimensions = { width: newWidth, height: newHeight };
      currentResizeDimensionsRef.current = newDimensions;
      setResizeDimensions(newDimensions);
    };

    // Handler for completing resize
    const handleResizeEnd = () => {
      // Hide shadow rectangle
      if (shadowRectRef.current) {
        shadowRectRef.current.style.display = 'none';
      }

      setIsResizing(false);

      // Get final dimensions from ref
      const finalDimensions = currentResizeDimensionsRef.current;
      if (!finalDimensions) return;

      // Apply dimensions to text input container
      if (textInputContainerRef.current) {
        textInputContainerRef.current.style.width = `${finalDimensions.width}px`;
        textInputContainerRef.current.style.height = `${finalDimensions.height}px`;

        // Update end point
        if (startPoint) {
          const newEndPoint = {
            x: startPoint.x + finalDimensions.width,
            y: startPoint.y + finalDimensions.height,
          };
          setEndPoint(newEndPoint);

          // Redraw rectangle on canvas
          setTimeout(() => {
            if (canvasRef.current) {
              const ctx = canvasRef.current.getContext('2d');
              if (ctx) {
                clearCanvas();

                ctx.strokeStyle = drawingColor;
                ctx.lineWidth = RECT_BORDER_WIDTH;
                ctx.beginPath();

                const updatedRect = getRectangleFromPoints(startPoint, newEndPoint);
                ctx.rect(updatedRect.left, updatedRect.top, updatedRect.width, updatedRect.height);
                ctx.stroke();
              }
            }
          }, 0);
        }
      }

      currentResizeDimensionsRef.current = null;

      // Remove event listeners
      document.removeEventListener('mousemove', handleResizeMove);
      document.removeEventListener('mouseup', handleResizeEnd);
      document.removeEventListener('touchmove', handleResizeMove, { passive: false } as EventListenerOptions);
      document.removeEventListener('touchend', handleResizeEnd);
    };

    // Add event listeners for both mouse and touch
    document.addEventListener('mousemove', handleResizeMove);
    document.addEventListener('mouseup', handleResizeEnd);
    document.addEventListener('touchmove', handleResizeMove, { passive: false });
    document.addEventListener('touchend', handleResizeEnd);
  };

  // Start resizing operation (mouse)
  const handleResizeStart = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    beginResize();
  };

  // Start resizing operation (touch)
  const handleResizeTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    beginResize();
  };

  // Handle finish drawing request
  useEffect(() => {
    if (requestFinishDrawing && showTextInput) {
      handleFinishDrawing();
    }
  }, [requestFinishDrawing]);

  // Handle cancel drawing request
  useEffect(() => {
    if (requestCancelDrawing && (isDrawing || showTextInput)) {
      resetDrawingState();
    }
  }, [requestCancelDrawing]);

  return (
    <div className={classes.textAreaDrawingLayer}>
      <canvas
        className={classes.drawingCanvas}
        onMouseDown={handleMouseDown}
        onMouseLeave={handleMouseUp}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onTouchCancel={handleTouchEnd}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchMove}
        onTouchStart={handleTouchStart}
        ref={canvasRef}
      />

      {/* Shadow rectangle for resize operations */}
      <div
        className={classes.shadowRect}
        ref={shadowRectRef}
        style={{
          display: 'none',
          position: 'absolute',
          pointerEvents: 'none',
          border: `2px dashed ${drawingColor}`,
          boxSizing: 'border-box',
        }}
      />

      {showTextInput && startPoint && endPoint && (
        <div
          className={classes.textInputContainer}
          ref={textInputContainerRef}
          style={{
            left: `${Math.min(startPoint.x, endPoint.x)}px`,
            top: `${Math.min(startPoint.y, endPoint.y)}px`,
            width: `${Math.abs(endPoint.x - startPoint.x)}px`,
            height: `${Math.abs(endPoint.y - startPoint.y)}px`,
          }}>
          <textarea
            className={classes.textInput}
            onChange={handleTextChange}
            placeholder='Введите текст...'
            ref={textareaRef}
            style={{
              fontSize: `${Math.max(baseFontSize * scale, 8)}px`, // Use calculated font size
              fontFamily: 'Arial', // Match the font used in renderTextArea
              lineHeight: '1.2', // Match the line height in renderTextArea
              color: drawingColor, // Match the text color with the drawing color
            }}
            value={text}
          />
          <button className={classes.finishButton} onClick={handleFinishDrawing} onTouchEnd={handleFinishDrawing}>
            {'Завершить'}
          </button>
          <div className={classes.resizeHandle} onMouseDown={handleResizeStart} onTouchStart={handleResizeTouchStart} />
        </div>
      )}
    </div>
  );
};

export default TextAreaDrawingLayer;
