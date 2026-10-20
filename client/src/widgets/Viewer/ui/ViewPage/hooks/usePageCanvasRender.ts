import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getMaxCanvasSize, getOptimalPixelRatio } from '../../../utils/canvasUtils';
import { enqueueRender, markRendered, RenderPriority, registerEvictor, unregisterPage } from '../../../utils/renderQueue';

interface UsePageCanvasRenderProps {
  distanceToCurrent: number;
  inView: boolean;
  isSelected: boolean;
  isZooming: boolean;
  page: PDFPageProxy;
  pageNumber: number;
  rotation: number;
  scale: number;
}

// Owns the canvas backing store, render task management, scale-threshold
// logic and rotation re-rendering for a single PDF page.
//
// Layout size is decoupled from the bitmap: the wrapper's CSS size is a pure
// function of scale+rotation applied at React commit time (see pageWidth /
// pageHeight), while the expensive page.render() runs asynchronously and is
// suppressed during zoom gestures — the browser CSS-stretches the existing
// bitmap in the meantime.
export const usePageCanvasRender = (props: UsePageCanvasRenderProps) => {
  const { page, pageNumber, scale, rotation, isSelected, distanceToCurrent, inView, isZooming } = props;

  const canvasRef = useRef<HTMLCanvasElement>(null!);
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  const [hasRendered, setHasRendered] = useState(false);
  const currentRenderTaskRef = useRef<RenderTask | null>(null);

  // Stable identity in the shared render queue / LRU registry
  const queueKeyRef = useRef(Symbol(`pdf-page-${pageNumber}`));

  // Latest visibility flags for the evictor (eviction is triggered by OTHER
  // pages completing renders, so it can't rely on effect deps)
  const inViewRef = useRef(inView);
  const isSelectedRef = useRef(isSelected);
  inViewRef.current = inView;
  isSelectedRef.current = isSelected;

  // Monotonic render generation — a stale/cancelled render can never clear
  // the flag of a newer in-flight render
  const renderGenRef = useRef(0);

  // Scale and rotation at which the canvas bitmap was last rendered
  const baseScaleRef = useRef<number>(scale);
  const renderedRotationRef = useRef<number>(rotation);
  // Whether the canvas backing store currently holds rendered content
  const hasBitmapRef = useRef(false);

  // Viewport at the current scale — drives the CSS layout size of the page.
  // Memoized so consumers (e.g. TextLayer) only update on real scale/rotation
  // changes, not on every render.
  const viewport = useMemo(
    () =>
      page.getViewport({
        scale,
        rotation: rotation || 0,
        dontFlip: false,
      }),
    [page, scale, rotation],
  );

  const pageWidth = Math.floor(viewport.width);
  const pageHeight = Math.floor(viewport.height);

  // Render the PDF page at the current scale — runs inside the shared
  // render queue (bounded concurrency), not directly from the effect
  const renderPageAtCurrentScale = useCallback(async () => {
    if (!page || !canvasRef.current) {
      return;
    }

    const gen = ++renderGenRef.current;

    // If there's an ongoing render task, cancel it first
    if (currentRenderTaskRef.current) {
      try {
        currentRenderTaskRef.current.cancel();
      } catch (_error) {
        // Ignore cancellation errors
      }
      currentRenderTaskRef.current = null;
    }

    // Create viewport with rotation at the current scale
    const currentViewport = page.getViewport({
      scale,
      rotation: rotation || 0,
      dontFlip: false,
    });

    // Set canvas dimensions to match viewport
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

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
        return;
      }
    }

    // Snapshot the current bitmap so the page never flashes blank while the
    // backing store is being resized (resizing clears the canvas). Freed
    // immediately after drawImage — no persistent extra canvas.
    let snapshot: HTMLCanvasElement | null = null;
    if (hasBitmapRef.current && canvas.width > 0 && canvas.height > 0) {
      snapshot = document.createElement('canvas');
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      snapshot.getContext('2d')?.drawImage(canvas, 0, 0);
    }

    canvas.width = desiredWidth;
    canvas.height = desiredHeight;

    // Stretch the old bitmap to fill until page.render() paints over it
    if (snapshot) {
      ctx.drawImage(snapshot, 0, 0, snapshot.width, snapshot.height, 0, 0, canvas.width, canvas.height);
    }

    // Scale for high DPI displays
    ctx.scale(pixelRatio, pixelRatio);

    // Set up render context
    const renderContext = {
      canvasContext: ctx,
      viewport: currentViewport,
      canvas: canvas,
    };

    try {
      // Render PDF page to the canvas
      const renderTask = page.render(renderContext);

      // A newer render was requested while page.render() was being set up —
      // cancel this one instead of racing it
      if (gen !== renderGenRef.current) {
        renderTask.cancel();
        return;
      }

      currentRenderTaskRef.current = renderTask;
      await renderTask.promise;

      // Stale render — a newer one is in flight, let it own the state
      if (gen !== renderGenRef.current) {
        return;
      }

      currentRenderTaskRef.current = null;
      baseScaleRef.current = scale;
      renderedRotationRef.current = rotation;
      hasBitmapRef.current = true;
      setHasRendered(true);
      markRendered(queueKeyRef.current);
    } catch (error: any) {
      // Ignore cancellation errors — a newer render owns the state
      if (gen === renderGenRef.current && !error?.message?.includes('cancelled')) {
        // Error rendering - will be retried on next render cycle
      }
    }
  }, [page, rotation, scale]);

  // Rendering and scale change handling.
  // The CSS layout size updates for every page on every commit (cheap), while
  // page.render() only runs for pages that need it.
  useEffect(() => {
    // Determine if this page should render:
    // 1. It's visible, OR
    // 2. It's the selected page, OR
    // 3. It's adjacent to the selected page (with a 1-page buffer)
    const isAdjacent = distanceToCurrent <= 1;
    const shouldRenderNow = inView || isSelected || isAdjacent;

    if (!shouldRenderNow) {
      return;
    }

    const rotationChanged = rotation !== renderedRotationRef.current;
    const isCurrentPage = isSelected;

    // Full render is needed only when:
    // 1. The canvas has no bitmap yet, OR
    // 2. Rotation changed, OR
    // 3. This is the current page and hasn't been marked as rendered yet, OR
    // 4. The scale changed and no zoom gesture is in progress — during wheel/
    //    pinch zoom the bitmap is CSS-stretched and re-rendered on settle
    const needsRender =
      !hasBitmapRef.current ||
      rotationChanged ||
      (isCurrentPage && !hasRendered) ||
      (!isZooming && scale !== baseScaleRef.current);

    if (needsRender) {
      const priority = isSelected ? RenderPriority.current : inView ? RenderPriority.visible : RenderPriority.adjacent;
      enqueueRender(queueKeyRef.current, priority, renderPageAtCurrentScale);
    }
  }, [
    page,
    rotation,
    scale,
    pageNumber,
    isSelected,
    distanceToCurrent,
    inView,
    hasRendered,
    isZooming,
    renderPageAtCurrentScale,
  ]);

  // Re-render when rotation changes
  useEffect(() => {
    const prevRotation = renderedRotationRef.current;

    if (rotation !== prevRotation) {
      // Force a re-render immediately (current-page priority)
      enqueueRender(queueKeyRef.current, RenderPriority.current, renderPageAtCurrentScale);

      // Set a timer to re-center this page after rotation is applied
      // This ensures the page stays as the current page even after layout changes
      setTimeout(() => {
        if (isSelected) {
          const pageElement = document.getElementById(`pdf-page-${pageNumber}`);
          if (pageElement) {
            pageElement.scrollIntoView({ behavior: 'auto', block: 'center' });
          }
        }
      }, 300);
    }
  }, [pageNumber, rotation, isSelected, renderPageAtCurrentScale]);

  // LRU eviction — when the shared rendered-page cap is exceeded, free this
  // page's canvas backing store (DOM node + CSS size stay, so scroll metrics
  // are unaffected). Refuse while the page is visible or selected.
  useEffect(() => {
    registerEvictor(queueKeyRef.current, () => {
      if (inViewRef.current || isSelectedRef.current) return false;

      if (currentRenderTaskRef.current) {
        try {
          currentRenderTaskRef.current.cancel();
        } catch (_error) {
          // Ignore cancellation errors
        }
        currentRenderTaskRef.current = null;
      }
      // Invalidate any in-flight async continuation
      renderGenRef.current += 1;

      const canvas = canvasRef.current;
      if (canvas && canvas.width > 0) {
        canvas.width = 0;
        canvas.height = 0;
      }
      hasBitmapRef.current = false;
      setHasRendered(false);
      return true;
    });

    return () => {
      unregisterPage(queueKeyRef.current);
    };
  }, []);

  // Cleanup render task on unmount or when page changes
  useEffect(() => {
    return () => {
      // Cancel any pending render tasks when the component unmounts or page changes
      if (currentRenderTaskRef.current) {
        currentRenderTaskRef.current.cancel();
        currentRenderTaskRef.current = null;
      }
      // Invalidate any in-flight async continuations
      renderGenRef.current += 1;
    };
  }, [pageNumber, page]);

  return { canvasRef, canvasWrapperRef, hasRendered, pageHeight, pageWidth, viewport };
};
