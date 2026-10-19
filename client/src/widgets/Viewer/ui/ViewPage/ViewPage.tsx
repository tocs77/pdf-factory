import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import { ViewerContext } from '../../model/context/viewerContext';
import type { Drawing } from '../../model/types/Drawings';
import { getMaxCanvasSize, getOptimalPixelRatio } from '../../utils/canvasUtils';
import { classNames } from '../../utils/classNames';
import { normalizeCoordinatesToZeroRotation } from '../../utils/rotationUtils';
import CompleteDrawings from '../CompleteDrawings/CompleteDrawings';
import { DraftLayer } from '../DraftLayer/DraftLayer';
import { DrawAreaLayer } from '../DrawAreaLayer/DrawAreaLayer';
import PinSelectionDrawingComponent from '../PinSelectionDrawingComponent/PinSelectionDrawingComponent';
import RectSelectionDrawingComponent from '../RectSelectionDrawingComponent/RectSelectionDrawingComponent';
import { TextLayer } from '../TextLayer/TextLayer';
import { ZoomAreaLayer } from '../ZoomAreaLayer/ZoomAreaLayer';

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
  selectedPage: number; // current selected page from parent
}

// Threshold for determining when to re-render at the current scale
// If scale difference is greater than this, re-render at the current scale
const SCALE_THRESHOLD = 0.8;

export const ViewPage = (props: ViewPageProps) => {
  const { page, pageNumber, id, className, drawings, onDrawingCreated, onBecameVisible, onDrawingClicked, selectedPage, mobile } =
    props;
  const { state } = useContext(ViewerContext);
  const { drawingMode, pageRotations, scale, currentDrawingPage, isPinchZooming, isWheelZooming, currentPage } = state;

  const canvasRef = useRef<HTMLCanvasElement>(null!);
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [isCentered, setIsCentered] = useState(false);
  const [hasRendered, setHasRendered] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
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
  const prevRotationRef = useRef<number>(pageRotations[pageNumber] || 0);
  const highQualityCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Track drag state to prevent drawing clicks after drag
  const isDraggingRef = useRef(false);
  const mouseDownPosRef = useRef({ x: 0, y: 0 });
  const dragThreshold = 5; // Pixels of movement to consider a drag

  // Get the rotation angle for this page
  const rotation = pageRotations[pageNumber] || 0;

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
      if (distance > dragThreshold) {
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

    // Check if click is inside any drawing's bounding box
    for (const drawing of drawings) {
      if (drawing.boundingBox && drawing.pageNumber === pageNumber) {
        const { left, right, top, bottom } = drawing.boundingBox;

        // Compare with normalized coordinates
        if (normalizedPoint.x >= left && normalizedPoint.x <= right && normalizedPoint.y >= top && normalizedPoint.y <= bottom) {
          // Make sure drawing.id is defined before passing to handler
          if (drawing.id) {
            // Use a type-safe approach with a local function
            const handleDrawingClick = onDrawingClicked as (id: string) => void;
            handleDrawingClick(drawing.id);
          }
          // Stop event propagation to prevent interference with drag-to-scroll
          event.stopPropagation();
          return;
        }
      }
    }
  };

  // Helper function to check if this page contains the center of the viewport
  const checkIfPageContainsViewportCenter = useCallback(() => {
    if (!containerRef.current) return false;

    // Get viewport dimensions and calculate midpoint
    const viewportHeight = window.innerHeight;
    const viewportCenter = window.scrollY + viewportHeight / 2;

    // Get page position
    const rect = containerRef.current.getBoundingClientRect();
    const pageTop = window.scrollY + rect.top;
    const pageBottom = pageTop + rect.height;

    // Check if viewport center is within this page
    return viewportCenter >= pageTop && viewportCenter <= pageBottom;
  }, []);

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
    const rotation = pageRotations[pageNumber] || 0;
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
  }, [pageNumber, pageRotations, selectedPage]);

  // Remove console log from visibility changes
  useEffect(() => {
    if (!containerRef.current) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];

        // Check if page is intersecting with the viewport
        // Use a very low threshold (0.0001) to handle high zoom levels where only a tiny
        // fraction of the page is visible but it's still on screen
        const isNowVisible = entry.isIntersecting && entry.intersectionRatio >= 0.0001;

        // Only update state if visibility actually changed to prevent unnecessary re-renders
        if (isNowVisible !== inView) {
          setInView(isNowVisible);
        }

        // Check if this page contains the center point of the viewport
        if (isNowVisible) {
          const nowCentered = checkIfPageContainsViewportCenter();
          setIsCentered(nowCentered);
        } else {
          setIsCentered(false);
        }
      },
      {
        rootMargin: '300px 0px', // Increase pre-rendering margin for high scales
        // Add very low thresholds (0.0001, 0.001) for high zoom scenarios where large pages
        // have only tiny fractions visible in small viewports
        threshold: [0.0001, 0.001, 0.01, 0.1, 0.2, 0.3, 0.4, 0.5],
      },
    );

    const currentContainer = containerRef.current; // Capture ref value
    if (currentContainer) {
      observer.observe(currentContainer);
    }

    // Also set up scroll handler to check centering continuously
    const handleScroll = () => {
      if (inView) {
        const nowCentered = checkIfPageContainsViewportCenter();
        setIsCentered(nowCentered);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      if (currentContainer) {
        observer.unobserve(currentContainer);
      }
      window.removeEventListener('scroll', handleScroll);
    };
  }, [inView, pageNumber, scale, checkIfPageContainsViewportCenter]);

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

  // Track when page becomes both visible and rendered
  useEffect(() => {
    // Only notify if page is centered AND has rendered its content
    if (isCentered && hasRendered && onBecameVisible) {
      onBecameVisible(pageNumber);
    }
  }, [isCentered, hasRendered, pageNumber, onBecameVisible]);

  // Track when the page is centered in the viewport
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          // Consider page "centered" when it's more than 50% visible
          const newIsCentered = entry.isIntersecting && entry.intersectionRatio >= 0.5;

          if (newIsCentered !== isCentered) {
            setIsCentered(newIsCentered);
          }
        });
      },
      {
        threshold: [0, 0.1, 0.5, 0.9], // Check multiple thresholds for better precision
      },
    );

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      observer.disconnect();
    };
  }, [pageNumber, isCentered]);

  const handleDrawingCreated = (drawing: Omit<Drawing, 'id'>) => {
    // Call the parent's onDrawingCreated with the enhanced drawing
    if (onDrawingCreated) {
      // Use type assertion to handle the Drawing union type
      onDrawingCreated(drawing);
    }
  };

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
            // Ensure the canvas wrapper adapts to rotation
            ...(rotation === 90 || rotation === 270
              ? {
                  width: 'auto',
                  height: 'auto',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                }
              : {}),
          }}>
          <canvas className={classes.pageCanvas} ref={canvasRef} />

          {/* Text Layer - only render when text tool is selected */}
          {(drawingMode === 'textUnderline' || drawingMode === 'textCrossedOut' || drawingMode === 'textHighlight') &&
            viewport && (
              <TextLayer
                mobile={mobile}
                onDrawingCreated={handleDrawingCreated}
                page={page}
                pageNumber={pageNumber}
                pdfCanvasRef={canvasRef}
                rotation={rotation}
                scale={scale}
                viewport={viewport}
              />
            )}

          {/* Drawing components - only render when respective tool is selected */}
          {shouldRenderDrawingLayers() && (
            <DraftLayer onDrawingCreated={handleDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={canvasRef} />
          )}
          {shouldRenderDrawingLayers() && drawingMode === 'drawArea' && (
            <DrawAreaLayer onDrawingCreated={handleDrawingCreated} pageNumber={pageNumber} pdfCanvasRef={canvasRef} />
          )}
          {/* Add rectSelection Layer */}
          {shouldRenderDrawingLayers() && drawingMode === 'rectSelection' && (
            <RectSelectionDrawingComponent
              onDrawingCreated={handleDrawingCreated}
              pageNumber={pageNumber}
              pdfCanvasRef={canvasRef}
            />
          )}

          {/* Add pinSelection Layer */}
          {shouldRenderDrawingLayers() && drawingMode === 'pinSelection' && (
            <PinSelectionDrawingComponent
              onDrawingCreated={handleDrawingCreated}
              pageNumber={pageNumber}
              pdfCanvasRef={canvasRef}
            />
          )}

          {/* Add zoomArea Layer */}
          {drawingMode === 'zoomArea' &&
            (currentDrawingPage === 0 || currentDrawingPage === -1 || currentDrawingPage === pageNumber) && (
              <ZoomAreaLayer pageNumber={pageNumber} pdfCanvasRef={canvasRef} />
            )}

          <CompleteDrawings drawings={drawings} pageNumber={pageNumber} />
        </div>
      </div>
    </div>
  );
};
