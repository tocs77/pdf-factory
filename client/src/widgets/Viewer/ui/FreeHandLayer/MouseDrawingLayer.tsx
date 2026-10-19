import type React from 'react';

import type { DrawingStyle } from '../../model/types/Drawings';

import classes from './FreeHandLayer.module.scss';

interface MouseDrawingLayerProps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  currentStyle: DrawingStyle;
  drawingMode: string;
  getRawCoordinates: (clientX: number, clientY: number) => { x: number; y: number };
  initializeCanvas: () => CanvasRenderingContext2D | null;
  isDrawing: boolean;
  onDraw: (coordinates: { x: number; y: number }) => void;
  onEndDrawing: () => void;
  onStartDrawing: (coordinates: { x: number; y: number }) => void;
}

export const MouseDrawingLayer = (props: MouseDrawingLayerProps) => {
  const {
    canvasRef,
    isDrawing,
    currentStyle,
    drawingMode,
    onStartDrawing,
    onDraw,
    onEndDrawing,
    getRawCoordinates,
    initializeCanvas,
  } = props;

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return; // Only react to left mouse button

    // Initialize or reinitialize the canvas
    const ctx = initializeCanvas();
    if (!ctx) return;

    // Get raw coordinates
    const { x, y } = getRawCoordinates(e.clientX, e.clientY);
    onStartDrawing({ x, y });

    // Start drawing
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.strokeStyle = currentStyle.strokeColor;
    ctx.lineWidth = currentStyle.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;

    // Get raw coordinates
    const { x, y } = getRawCoordinates(e.clientX, e.clientY);
    onDraw({ x, y });
  };

  const endDrawing = () => {
    if (!isDrawing || drawingMode !== 'freehand') {
      return;
    }

    onEndDrawing();
  };

  const handleMouseEnter = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // Left mouse button was released outside canvas - end drawing
    if (!(e.buttons & 1)) return;

    // Get raw coordinates
    const { x, y } = getRawCoordinates(e.clientX, e.clientY);

    // End current drawing - saves path to allPaths
    onEndDrawing();

    // Initialize or reinitialize the canvas
    const ctx = initializeCanvas();
    if (!ctx) return;

    onStartDrawing({ x, y });

    // Start drawing
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.strokeStyle = currentStyle.strokeColor;
    ctx.lineWidth = currentStyle.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };

  return (
    <canvas
      className={classes.drawingCanvas}
      data-testid='freehand-drawing-canvas-mouse'
      onMouseDown={startDrawing}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={endDrawing}
      onMouseMove={draw}
      onMouseUp={endDrawing}
      ref={canvasRef}
    />
  );
};
