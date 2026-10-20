import type { PDFPageProxy } from 'pdfjs-dist';
import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { classNames } from '../../utils/classNames';
import { forceReleaseDrag, setSliderDragging } from '../../utils/dragControl/dragControl';

import classes from './ComparePageSideBySide.module.scss';

interface ComparePageSideBySideProps {
  className?: string;
  comparePage: PDFPageProxy | null;
  id: string;
  isZooming: boolean;
  onBecameVisible?: (pageNumber: number) => void;
  page: PDFPageProxy;
  pageNumber: number;
  rotation: number;
  scale: number;
}

const ComparePageSideBySideComponent: React.FC<ComparePageSideBySideProps> = ({
  page,
  comparePage,
  pageNumber,
  id,
  className,
  onBecameVisible,
  isZooming,
  rotation,
  scale,
}) => {
  const primaryCanvasRef = useRef<HTMLCanvasElement>(null!);
  const compareCanvasRef = useRef<HTMLCanvasElement>(null!);
  const containerRef = useRef<HTMLDivElement>(null);
  const sideBySideContainerRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);

  const [inView, setInView] = useState(false);
  const [hasRenderedPrimary, setHasRenderedPrimary] = useState(false);
  const [hasRenderedCompare, setHasRenderedCompare] = useState(false);
  const [sliderPosition, setSliderPosition] = useState(50);
  const [isDraggingSlider, setIsDraggingSlider] = useState(false);

  // Monotonic render generation per canvas — stale renders can't clobber newer state
  const primaryGenRef = useRef(0);
  const compareGenRef = useRef(0);
  const primaryTaskRef = useRef<ReturnType<typeof page.render> | null>(null);
  const compareTaskRef = useRef<ReturnType<typeof page.render> | null>(null);

  // CSS layout size is a synchronous function of scale+rotation — the canvas
  // bitmaps CSS-stretch during zoom and re-render when the gesture settles
  const primaryViewport = useMemo(() => page.getViewport({ scale, rotation, dontFlip: false }), [page, scale, rotation]);
  const compareViewport = useMemo(
    () => comparePage?.getViewport({ scale, rotation, dontFlip: false }),
    [comparePage, scale, rotation],
  );

  const primaryCSSWidth = Math.floor(primaryViewport.width);
  const primaryCSSHeight = Math.floor(primaryViewport.height);
  const compareCSSWidth = compareViewport ? Math.floor(compareViewport.width) : 0;
  const compareCSSHeight = compareViewport ? Math.floor(compareViewport.height) : 0;

  const maxWidth = Math.max(primaryCSSWidth, compareCSSWidth);
  const maxHeight = Math.max(primaryCSSHeight, compareCSSHeight);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const isNowVisible = entry.isIntersecting && entry.intersectionRatio >= 0.1;

        if (isNowVisible !== inView) {
          setInView(isNowVisible);
        }
      },
      {
        rootMargin: '200px 0px',
        threshold: 0.1,
      },
    );
    const currentContainer = containerRef.current;
    if (currentContainer) {
      observer.observe(currentContainer);
    }
    return () => {
      if (currentContainer) {
        observer.unobserve(currentContainer);
      }
    };
  }, [inView]);

  useEffect(() => {
    const isContentRendered = hasRenderedPrimary && (!comparePage || hasRenderedCompare);

    if (inView && isContentRendered && onBecameVisible) {
      onBecameVisible(pageNumber);
    }
  }, [inView, hasRenderedPrimary, hasRenderedCompare, comparePage, pageNumber, onBecameVisible]);

  const shouldRender = inView || hasRenderedPrimary || hasRenderedCompare;

  const renderPageToCanvas = useCallback(
    async (
      pdfPage: PDFPageProxy | null,
      canvasRef: React.RefObject<HTMLCanvasElement>,
      setHasRendered: (value: boolean) => void,
      genRef: React.MutableRefObject<number>,
      taskRef: React.MutableRefObject<ReturnType<typeof page.render> | null>,
    ) => {
      // During a zoom gesture the existing bitmap CSS-stretches — the
      // re-render happens once the gesture settles
      if (isZooming) return;

      const gen = ++genRef.current;
      setHasRendered(false);

      if (!pdfPage || !canvasRef.current || !shouldRender) {
        if (canvasRef.current) {
          const ctx = canvasRef.current.getContext('2d');
          ctx?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
        }
        return;
      }

      const canvas = canvasRef.current;
      const currentViewport = pdfPage.getViewport({ scale, rotation, dontFlip: false });
      const outputScale = window.devicePixelRatio || 1;

      const cssWidth = Math.floor(currentViewport.width);
      const cssHeight = Math.floor(currentViewport.height);
      canvas.width = Math.floor(cssWidth * outputScale);
      canvas.height = Math.floor(cssHeight * outputScale);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.scale(outputScale, outputScale);
      const renderContext = { canvasContext: ctx, viewport: currentViewport, canvas: canvasRef.current };

      try {
        ctx.clearRect(0, 0, canvas.width / outputScale, canvas.height / outputScale);
        const renderTask = pdfPage.render(renderContext);
        taskRef.current = renderTask;
        await renderTask.promise;
        if (gen !== genRef.current) return;
        taskRef.current = null;
        setHasRendered(true);
      } catch (error: any) {
        if (error.name !== 'RenderingCancelledException') {
          console.error(`Error rendering PDF page ${pageNumber} for side-by-side:`, error);
        } else {
          console.debug(`Rendering cancelled for page ${pageNumber} (side-by-side)`);
        }
        if (gen === genRef.current) {
          setHasRendered(false);
        }
      }
    },
    [shouldRender, scale, rotation, pageNumber, isZooming, page],
  );

  useEffect(() => {
    renderPageToCanvas(page, primaryCanvasRef, setHasRenderedPrimary, primaryGenRef, primaryTaskRef);
  }, [page, renderPageToCanvas]);

  useEffect(() => {
    renderPageToCanvas(comparePage, compareCanvasRef, setHasRenderedCompare, compareGenRef, compareTaskRef);
  }, [comparePage, renderPageToCanvas]);

  // Cancel in-flight renders on unmount
  useEffect(() => {
    return () => {
      primaryGenRef.current += 1;
      compareGenRef.current += 1;
      primaryTaskRef.current?.cancel();
      compareTaskRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    const touchMoveOptions = { passive: false, capture: true };

    const updateSliderPosition = (clientX: number) => {
      if (!sideBySideContainerRef.current) return;

      const rect = sideBySideContainerRef.current.getBoundingClientRect();
      const newX = clientX - rect.left;
      let newSliderPosition = (newX / rect.width) * 100;

      newSliderPosition = Math.max(0, Math.min(100, newSliderPosition));
      setSliderPosition(newSliderPosition);
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!isDraggingSlider) return;

      event.preventDefault();
      event.stopPropagation();
      updateSliderPosition(event.clientX);
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (!isDraggingSlider) return;

      event.preventDefault();
      event.stopPropagation();

      const touch = event.touches[0];
      if (touch) {
        updateSliderPosition(touch.clientX);
      }
    };

    const handleMouseUp = (event: MouseEvent) => {
      event.stopPropagation();
      setIsDraggingSlider(false);
      if (sliderRef.current) sliderRef.current.style.cursor = 'col-resize';
      document.body.classList.remove('resizingHorizontal');
      setSliderDragging(false);
    };

    const handleTouchEnd = (event: TouchEvent) => {
      event.stopPropagation();
      setIsDraggingSlider(false);
      if (sliderRef.current) sliderRef.current.style.cursor = 'col-resize';
      document.body.classList.remove('resizingHorizontal');
      setSliderDragging(false);
    };

    if (isDraggingSlider) {
      setSliderDragging(true);
      if (sliderRef.current) sliderRef.current.style.cursor = 'col-resize';
      document.body.classList.add('resizingHorizontal');

      document.addEventListener('mousemove', handleMouseMove, true);
      document.addEventListener('mouseup', handleMouseUp, true);
      document.addEventListener('touchmove', handleTouchMove, touchMoveOptions);
      document.addEventListener('touchend', handleTouchEnd, true);
      document.addEventListener('touchcancel', handleTouchEnd, true);
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove, true);
      document.removeEventListener('mouseup', handleMouseUp, true);
      document.removeEventListener('touchmove', handleTouchMove, touchMoveOptions);
      document.removeEventListener('touchend', handleTouchEnd, true);
      document.removeEventListener('touchcancel', handleTouchEnd, true);

      if (sliderRef.current) sliderRef.current.style.cursor = 'col-resize';
      document.body.classList.remove('resizingHorizontal');
      setSliderDragging(false);
    };
  }, [isDraggingSlider]);

  useEffect(() => {
    const handleGlobalMouseUp = () => {
      if (isDraggingSlider) {
        setIsDraggingSlider(false);
        forceReleaseDrag();
      }
    };

    const handleGlobalTouchEnd = () => {
      if (isDraggingSlider) {
        setIsDraggingSlider(false);
        forceReleaseDrag();
      }
    };

    window.addEventListener('mouseup', handleGlobalMouseUp);
    window.addEventListener('touchend', handleGlobalTouchEnd);
    window.addEventListener('touchcancel', handleGlobalTouchEnd);

    return () => {
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      window.removeEventListener('touchend', handleGlobalTouchEnd);
      window.removeEventListener('touchcancel', handleGlobalTouchEnd);
    };
  }, [isDraggingSlider]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isDraggingSlider) {
        setIsDraggingSlider(false);
        forceReleaseDrag();
      }
    };

    if (isDraggingSlider) {
      window.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isDraggingSlider]);

  const handleSliderMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setSliderDragging(true);
    setIsDraggingSlider(true);
  };

  const handleSliderTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setSliderDragging(true);
    setIsDraggingSlider(true);
  };

  return (
    <div className={classNames(classes.pageContainer, {}, [className])} data-page-number={pageNumber} id={id} ref={containerRef}>
      {shouldRender && (
        <div className={classes.sideBySideWrapper} ref={sideBySideContainerRef} style={{ width: maxWidth, height: maxHeight }}>
          <div
            className={classNames(classes.pageHalf, {}, [classes.comparePage])}
            style={{ clipPath: `inset(0 0 0 ${sliderPosition}%)` }}>
            <div className={classes.canvasContainer}>
              {comparePage ? (
                <canvas
                  className={classes.pageCanvas}
                  id={`compare-canvas-${pageNumber}`}
                  ref={compareCanvasRef}
                  style={{ width: compareCSSWidth, height: compareCSSHeight }}
                />
              ) : (
                <div className={classes.noComparePage}>No comparison page selected</div>
              )}
            </div>
          </div>

          <div className={classes.pageHalf} style={{ clipPath: `inset(0 ${100 - sliderPosition}% 0 0)` }}>
            <div className={classes.canvasContainer}>
              {page && (
                <canvas
                  className={classes.pageCanvas}
                  id={`primary-canvas-${pageNumber}`}
                  ref={primaryCanvasRef}
                  style={{ width: primaryCSSWidth, height: primaryCSSHeight }}
                />
              )}
            </div>
          </div>

          <div
            className={classNames(classes.sliderHandle, {}, ['sliderHandle'])}
            data-dragscroll-ignore='true'
            onMouseDown={handleSliderMouseDown}
            onMouseMove={(e) => isDraggingSlider && e.stopPropagation()}
            onMouseUp={(e) => isDraggingSlider && e.stopPropagation()}
            onTouchEnd={(e) => isDraggingSlider && e.stopPropagation()}
            onTouchMove={(e) => isDraggingSlider && e.stopPropagation()}
            onTouchStart={handleSliderTouchStart}
            ref={sliderRef}
            style={{ left: `${sliderPosition}%` }}>
            <div className={classNames(classes.sliderLine, {}, ['sliderLine'])}></div>
          </div>
        </div>
      )}
      {!shouldRender && <div style={{ height: '500px', border: '1px dashed lightgrey' }}>Loading...</div>}
    </div>
  );
};

export const ComparePageSideBySide = memo(ComparePageSideBySideComponent);
