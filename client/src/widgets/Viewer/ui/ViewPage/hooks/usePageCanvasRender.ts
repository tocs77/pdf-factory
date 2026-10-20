import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';

import { getMaxCanvasSize, getOptimalPixelRatio } from '../../../utils/canvasUtils';

interface UsePageCanvasRenderProps {
  inView: boolean;
  isPinchZooming: boolean;
  isWheelZooming: boolean;
  page: PDFPageProxy;
  pageNumber: number;
  rotation: number;
  scale: number;
  selectedPage: number;
}

// Threshold for determining when to re-render at the current scale
// If scale difference is greater than this, re-render at the current scale
const SCALE_THRESHOLD = 0.8;

// Owns the canvas backing store, render task management, scale-threshold
// logic and rotation re-rendering for a single PDF page
export const usePageCanvasRender = (props: UsePageCanvasRenderProps) => {
  const { page, pageNumber, scale, rotation, selectedPage, inView, isPinchZooming, isWheelZooming } = props;

  const canvasRef = useRef<HTMLCanvasElement>(null!);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const [hasRendered, setHasRendered] = useState(false);
  const [viewport, setViewport] = useState<any>(null);
  const [baseViewport, setBaseViewport] = useState<any>(null);
  const currentRenderTaskRef = useRef<RenderTask | null>(null);
  const isRenderingRef = useRef<boolean>(false);

  // Track the scale at which the PDF was last rendered
  const [baseScale, setBaseScale] = useState<number>(scale);

  // Track when HQ canvas was created and at what scale
  const hqCanvasScaleRef = useRef<number>(0);
  // Track the actual pixelRatio used when rendering (may be reduced due to canvas size limits)
  const actualPixelRatioRef = useRef<number>(window.devicePixelRatio || 1);

  // Refs to track previous rotation to avoid unnecessary re-renders
  const prevRotationRef = useRef<number>(rotation);
  const highQualityCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Render the PDF page at the current scale
  const renderPageAtCurrentScale = async () => {
    if (!page || !canvasRef.current) {
      return;
    }

    try {
      // If there's an ongoing render task, cancel it first
      if (currentRenderTaskRef.current) {
        try {
          currentRenderTaskRef.current.cancel();
        } catch (_error) {
          // Ignore cancellation errors
        }
        currentRenderTaskRef.current = null;
        // Reset render flag when cancelling so new render can proceed
        if (isRenderingRef.current) {
          isRenderingRef.current = false;
        }
      }

      // Set rendering flag to prevent concurrent renders
      if (isRenderingRef.current) {
        return;
      }

      isRenderingRef.current = true;

      // Clean up old high-quality canvas to free memory before creating new one
      if (highQualityCanvasRef.current) {
        // Clear the canvas to free memory
        const oldCanvas = highQualityCanvasRef.current;
        const oldCtx = oldCanvas.getContext('2d');
        if (oldCtx) {
          oldCtx.clearRect(0, 0, oldCanvas.width, oldCanvas.height);
        }
        highQualityCanvasRef.current = null;
      }

      // Create viewport with rotation at the current scale
      const currentViewport = page.getViewport({
        scale,
        rotation: rotation || 0,
        dontFlip: false,
      });

      // Update viewport state
      setViewport(currentViewport);
      setBaseViewport(currentViewport);

      // Set canvas dimensions to match viewport
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      // Set display size of canvas (CSS pixels)
      const isRotated90or270 = rotation === 90 || rotation === 270;

      if (isRotated90or270) {
        if (canvasWrapperRef.current) {
          canvasWrapperRef.current.style.width = `${Math.floor(currentViewport.width)}px`;
          canvasWrapperRef.current.style.height = `${Math.floor(currentViewport.height)}px`;
        }
        canvas.style.width = `${Math.floor(currentViewport.width)}px`;
        canvas.style.height = `${Math.floor(currentViewport.height)}px`;
      } else {
        canvas.style.width = `${Math.floor(currentViewport.width)}px`;
        canvas.style.height = `${Math.floor(currentViewport.height)}px`;
        if (canvasWrapperRef.current) {
          canvasWrapperRef.current.style.width = canvas.style.width;
          canvasWrapperRef.current.style.height = canvas.style.height;
        }
      }

      // Apply device pixel ratio for high-resolution rendering
      // Use optimal pixelRatio (reduced for small screens to save memory)
      let pixelRatio = getOptimalPixelRatio();

      // Calculate desired size
      let desiredWidth = Math.floor(currentViewport.width * pixelRatio);
      let desiredHeight = Math.floor(currentViewport.height * pixelRatio);

      // Check for canvas size limits and adjust pixelRatio if necessary
      const maxCanvasSize = getMaxCanvasSize();
      if (desiredWidth > maxCanvasSize || desiredHeight > maxCanvasSize) {
        // Calculate what pixelRatio would fit within limits
        const maxRatioX = maxCanvasSize / currentViewport.width;
        const maxRatioY = maxCanvasSize / currentViewport.height;
        const adjustedPixelRatio = Math.min(maxRatioX, maxRatioY, pixelRatio);

        pixelRatio = adjustedPixelRatio;
        desiredWidth = Math.floor(currentViewport.width * pixelRatio);
        desiredHeight = Math.floor(currentViewport.height * pixelRatio);

        // Safety check: If pixelRatio is too low (< 0.5), the quality will be terrible
        // Better to skip rendering than crash the browser
        if (pixelRatio < 0.5) {
          isRenderingRef.current = false;
          return;
        }
      }

      // Store the actual pixelRatio used (may be reduced)
      actualPixelRatioRef.current = pixelRatio;

      canvas.width = desiredWidth;
      canvas.height = desiredHeight;

      // Clear the canvas
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Scale for high DPI displays
      ctx.scale(pixelRatio, pixelRatio);

      // Set up render context
      const renderContext = {
        canvasContext: ctx,
        viewport: currentViewport,
        canvas: canvas,
      };

      // Render PDF page to the canvas
      const renderTask = page.render(renderContext);
      currentRenderTaskRef.current = renderTask;

      await renderTask.promise;
      currentRenderTaskRef.current = null;

      // Create a copy of the rendered canvas for future scaling operations
      const backupCanvas = document.createElement('canvas');

      // Since we already limited the main canvas size, backup can be 1:1 copy
      backupCanvas.width = canvas.width;
      backupCanvas.height = canvas.height;
      const backupCtx = backupCanvas.getContext('2d', { willReadFrequently: true });
      if (backupCtx) {
        // Copy canvas content 1:1
        backupCtx.drawImage(canvas, 0, 0);

        highQualityCanvasRef.current = backupCanvas;
        hqCanvasScaleRef.current = scale; // Track the scale at which this canvas was created
      }

      // Update the base scale
      setBaseScale(scale);

      setHasRendered(true);
    } catch (error: any) {
      // Ignore cancellation errors
      if (!error?.message?.includes('cancelled')) {
        // Error rendering - will be retried on next render cycle
      }
    } finally {
      isRenderingRef.current = false;
    }
  };

  // Apply scale to the display canvas
  const updateDisplayCanvas = () => {
    if (!canvasRef.current || !highQualityCanvasRef.current || !baseViewport) {
      return;
    }

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return;
    }

    // Calculate the current viewport based on user scale
    const currentViewport = page.getViewport({
      scale,
      rotation: rotation || 0,
      dontFlip: false,
    });

    // Update viewport state
    setViewport(currentViewport);

    // Set display size of canvas (CSS pixels)
    const isRotated90or270 = rotation === 90 || rotation === 270;

    if (isRotated90or270) {
      if (canvasWrapperRef.current) {
        canvasWrapperRef.current.style.width = `${Math.floor(currentViewport.width)}px`;
        canvasWrapperRef.current.style.height = `${Math.floor(currentViewport.height)}px`;
      }
      canvas.style.width = `${Math.floor(currentViewport.width)}px`;
      canvas.style.height = `${Math.floor(currentViewport.height)}px`;
    } else {
      canvas.style.width = `${Math.floor(currentViewport.width)}px`;
      canvas.style.height = `${Math.floor(currentViewport.height)}px`;
      if (canvasWrapperRef.current) {
        canvasWrapperRef.current.style.width = canvas.style.width;
        canvasWrapperRef.current.style.height = canvas.style.height;
      }
    }

    // Apply device pixel ratio for high-resolution rendering
    // Use the actual pixelRatio that was used when creating the HQ canvas
    // If not set, use optimal pixelRatio (reduced for small screens)
    let pixelRatio = actualPixelRatioRef.current || getOptimalPixelRatio();

    // Calculate desired size
    let desiredWidth = Math.floor(currentViewport.width * pixelRatio);
    let desiredHeight = Math.floor(currentViewport.height * pixelRatio);

    // Check for canvas size limits (same as in renderPageAtCurrentScale)
    const maxCanvasSize = getMaxCanvasSize();
    if (desiredWidth > maxCanvasSize || desiredHeight > maxCanvasSize) {
      const maxRatioX = maxCanvasSize / currentViewport.width;
      const maxRatioY = maxCanvasSize / currentViewport.height;
      pixelRatio = Math.min(maxRatioX, maxRatioY, pixelRatio);
      desiredWidth = Math.floor(currentViewport.width * pixelRatio);
      desiredHeight = Math.floor(currentViewport.height * pixelRatio);
    }

    // Set actual size in memory
    canvas.width = desiredWidth;
    canvas.height = desiredHeight;

    // Save the context state before transformations
    ctx.save();

    // Clear the canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Apply the scaling
    ctx.scale(pixelRatio, pixelRatio);

    // Calculate dimensions for drawing
    // IMPORTANT: Use the actual high-quality canvas dimensions, not calculated values
    const sourceWidth = highQualityCanvasRef.current.width;
    const sourceHeight = highQualityCanvasRef.current.height;
    const targetWidth = currentViewport.width;
    const targetHeight = currentViewport.height;

    // Draw the high quality canvas onto the display canvas with proper scaling
    ctx.drawImage(highQualityCanvasRef.current, 0, 0, sourceWidth, sourceHeight, 0, 0, targetWidth, targetHeight);

    // Restore context state (removes transformations)
    ctx.restore();
  };

  // Initial rendering and scale change handling
  useEffect(() => {
    const handleRenderOrUpdate = async () => {
      // Determine if this page should render:
      // 1. It's visible, OR
      // 2. It's the selected page, OR
      // 3. It's adjacent to the selected page (with a 1-page buffer)
      const isAdjacent = Math.abs(pageNumber - selectedPage) <= 1;
      const shouldRenderNow = inView || pageNumber === selectedPage || isAdjacent;

      if (!shouldRenderNow) {
        return;
      }

      // Calculate scale difference for determining if full render is needed
      const scaleDifference = Math.abs(scale - baseScale);
      const rotationChanged = rotation !== prevRotationRef.current;
      const isCurrentPage = pageNumber === selectedPage;

      // Check if HQ canvas actually has content
      let hqIsEmpty = false;
      if (highQualityCanvasRef.current) {
        try {
          const hqCtx = highQualityCanvasRef.current.getContext('2d', { willReadFrequently: true });
          if (hqCtx) {
            const hqW = highQualityCanvasRef.current.width;
            const hqH = highQualityCanvasRef.current.height;
            const imageData = hqCtx.getImageData(Math.floor(hqW / 2), Math.floor(hqH / 2), 1, 1);
            hqIsEmpty = imageData.data[3] === 0; // Check if alpha is 0
          }
        } catch {
          hqIsEmpty = true; // If we can't check, assume empty
        }
      }

      // For initial render or when scale difference exceeds threshold
      if (
        // Only do a full render if:
        // 1. Never rendered before, OR
        // 2. No high quality canvas available, OR
        // 3. HQ canvas exists but is EMPTY (no content), OR
        // 4. Scale difference exceeds threshold AND not currently pinch/wheel zooming, OR
        // 5. Rotation changed, OR
        // 6. This is the current page and hasn't been marked as rendered yet (force render for current page)
        !highQualityCanvasRef.current ||
        hqIsEmpty ||
        (scaleDifference > SCALE_THRESHOLD && !isPinchZooming && !isWheelZooming) ||
        rotationChanged ||
        (isCurrentPage && !hasRendered)
      ) {
        // Update the rotation ref
        prevRotationRef.current = rotation;
        // Render PDF at current scale directly
        await renderPageAtCurrentScale();
      } else {
        // Just update display canvas with scaling
        updateDisplayCanvas();
      }
    };

    handleRenderOrUpdate();
  }, [page, rotation, scale, pageNumber, selectedPage, inView, baseScale, isPinchZooming, isWheelZooming]);

  // Re-render when rotation changes
  useEffect(() => {
    const prevRotation = prevRotationRef.current;

    if (rotation !== prevRotation) {
      // For rotation changes we need to reset the high quality canvas
      // because content needs to be re-rendered at the new rotation angle
      highQualityCanvasRef.current = null;
      prevRotationRef.current = rotation;

      // Force a re-render immediately
      renderPageAtCurrentScale();

      // Set a timer to re-center this page after rotation is applied
      // This ensures the page stays as the current page even after layout changes
      setTimeout(() => {
        if (pageNumber === selectedPage) {
          const pageElement = document.getElementById(`pdf-page-${pageNumber}`);
          if (pageElement) {
            pageElement.scrollIntoView({ behavior: 'auto', block: 'center' });
          }
        }
      }, 300);
    }
  }, [pageNumber, rotation, selectedPage]);

  // In the part where hasRendered is updated
  useEffect(() => {
    // Reset rendering state only when page or rotation changes, not on scale changes
    if (!page) return undefined;

    // Only reset hasRendered if:
    // 1. Page changes, or
    // 2. Rotation changes
    // Do NOT reset it for scale changes
    const shouldResetRender = !hasRendered;

    if (shouldResetRender) {
      // Mark as rendered after a short delay to ensure canvas has fully drawn
      const renderTimeout = setTimeout(() => {
        setHasRendered(true);
      }, 500);

      return () => {
        clearTimeout(renderTimeout);
      };
    }

    return undefined;
  }, [page, pageNumber, rotation, hasRendered]);

  // Cleanup render task on unmount or when page changes
  useEffect(() => {
    return () => {
      // Cancel any pending render tasks when the component unmounts or page changes
      if (currentRenderTaskRef.current) {
        currentRenderTaskRef.current.cancel();
        currentRenderTaskRef.current = null;
      }
    };
  }, [pageNumber, page]);

  return { canvasRef, canvasWrapperRef, hasRendered, viewport };
};
