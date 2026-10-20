import { usePinch } from '@use-gesture/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import type { Action } from '../model/types/viewerSchema';

// Zoom configuration constants
const MIN_ZOOM_SCALE = 0.5; // Minimum zoom level (50%)
const MAX_ZOOM_SCALE = 5; // Maximum zoom level (500%)
const ZOOM_SETTLE_DELAY_MS = 180; // Wheel silence before a gesture is considered finished
const WHEEL_ZOOM_SPEED = 0.002; // Scale factor per pixel of deltaY
const WHEEL_LINE_HEIGHT = 16; // Approximate pixels per line for deltaMode=1
const KEYBOARD_ZOOM_STEP = 0.1;
const RESET_ZOOM_SCALE = 1.5; // Ctrl+0 target (matches initialViewerState.scale)

const clampScale = (scale: number): number => Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, scale));

// Anchor point captured before a scale dispatch. relX/relY are the anchor
// position in container-viewport pixels.
//
// When a page element sits under the anchor we store the element + the
// anchor's fractional position inside it — this survives the fixed inter-page
// gaps and auto-centering margins, which do NOT scale with zoom (pure
// scroll-ratio math drifts on multi-page documents). The scroll/scale fields
// are the fallback for anchors over a gap between pages.
interface ZoomAnchor {
  el: HTMLElement | null;
  fx: number;
  fy: number;
  relX: number;
  relY: number;
  scale: number;
  scrollLeft: number;
  scrollTop: number;
}

interface UseViewerZoomProps {
  containerRef: React.RefObject<HTMLDivElement>;
  dispatch: React.Dispatch<Action>;
  pinchEnabled: boolean;
  scale: number;
  zoomWithCtrl: boolean;
}

/**
 * Continuous, anchored zoom for the PDF viewer.
 *
 * Instead of scaling a single page element with a CSS transform and
 * re-measuring on gesture end, every zoom input dispatches a real `setScale`
 * (rAF-throttled). Because page layout size is a synchronous function of
 * scale, the anchored scroll position is restored with pure math in a
 * useLayoutEffect before paint — no DOM measuring, no double-rAF races.
 */
export const useViewerZoom = ({ scale, dispatch, containerRef, zoomWithCtrl, pinchEnabled }: UseViewerZoomProps) => {
  // Track committed scale without recreating listeners
  const scaleRef = useRef(scale);
  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  const zoomWithCtrlRef = useRef(zoomWithCtrl);
  useEffect(() => {
    zoomWithCtrlRef.current = zoomWithCtrl;
  }, [zoomWithCtrl]);

  const pendingAnchorRef = useRef<ZoomAnchor | null>(null);
  const pendingScaleRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const isWheelZoomingRef = useRef(false);
  const isPinchZoomingRef = useRef(false);
  const settleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pinchEnabledRef = useRef(pinchEnabled);
  useEffect(() => {
    pinchEnabledRef.current = pinchEnabled;
  }, [pinchEnabled]);

  // Programmatic entry point shared by wheel, keyboard, pinch and toolbar.
  // clientX/clientY default to the container center when omitted.
  const zoomTo = useCallback(
    (targetScale: number, clientX?: number, clientY?: number) => {
      const container = containerRef.current;
      if (!container) return;

      const clamped = clampScale(targetScale);
      const committed = scaleRef.current;

      // Nothing to do — don't leave a stale anchor for an unrelated commit
      if (pendingScaleRef.current === null && clamped === committed) {
        return;
      }

      const rect = container.getBoundingClientRect();
      const anchorX = clientX !== undefined ? clientX : rect.left + rect.width / 2;
      const anchorY = clientY !== undefined ? clientY : rect.top + rect.height / 2;

      const anchor: ZoomAnchor = {
        el: null,
        fx: 0,
        fy: 0,
        relX: anchorX - rect.left,
        relY: anchorY - rect.top,
        scrollLeft: container.scrollLeft,
        scrollTop: container.scrollTop,
        scale: committed,
      };

      // Anchor to the page element under the point — its fractional offset is
      // layout-invariant, so re-measuring after the commit is exact
      const el = document.elementFromPoint(anchorX, anchorY)?.closest('[data-page-number]');
      if (el instanceof HTMLElement && container.contains(el)) {
        const elRect = el.getBoundingClientRect();
        anchor.el = el;
        anchor.fx = elRect.width > 0 ? (anchorX - elRect.left) / elRect.width : 0.5;
        anchor.fy = elRect.height > 0 ? (anchorY - elRect.top) / elRect.height : 0.5;
      }

      pendingAnchorRef.current = anchor;

      pendingScaleRef.current = clamped;
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          if (pendingScaleRef.current !== null) {
            dispatch({ type: 'setScale', payload: pendingScaleRef.current });
            pendingScaleRef.current = null;
          }
        });
      }
    },
    [containerRef, dispatch],
  );

  // Restore the anchored point immediately after the scale commit, before paint.
  // Layout size is already updated at this point, so scroll ranges are correct.
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;

    const container = containerRef.current;
    if (!anchor || !container || anchor.scale === 0) return;

    // Element-anchored restore: re-measure where the anchored fraction of the
    // page ended up and shift scroll so it sits back under the cursor
    if (anchor.el && container.contains(anchor.el)) {
      const elRect = anchor.el.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      container.scrollLeft += elRect.left + anchor.fx * elRect.width - (containerRect.left + anchor.relX);
      container.scrollTop += elRect.top + anchor.fy * elRect.height - (containerRect.top + anchor.relY);
      return;
    }

    // Fallback (anchor over a gap between pages): uniform scale math
    const ratio = scale / anchor.scale;
    if (ratio === 1) return;

    container.scrollLeft = anchor.scrollLeft * ratio + anchor.relX * (ratio - 1);
    container.scrollTop = anchor.scrollTop * ratio + anchor.relY * (ratio - 1);
  }, [scale, containerRef]);

  // Wheel zoom — continuous, proportional to deltaY, anchored to the cursor.
  // Attached to document (capture) rather than the container directly: the
  // container only mounts after the PDF loads, so a mount-time effect would
  // find containerRef.current === null and never attach. Events are still
  // scoped — the handler ignores wheel events whose target is outside the
  // viewer container.
  useEffect(() => {
    const handleWheel = (e: WheelEvent) => {
      const container = containerRef.current;

      // Outside the viewer: still suppress Ctrl+wheel browser zoom while the
      // viewer is mounted, but leave regular wheel scrolling untouched
      if (!container?.contains(e.target as Node)) {
        if (e.ctrlKey) e.preventDefault();
        return;
      }

      const shouldZoom = zoomWithCtrlRef.current ? e.ctrlKey : true;
      if (!shouldZoom) return;

      e.preventDefault();

      // Mark the gesture so pages skip expensive re-renders mid-zoom
      if (!isWheelZoomingRef.current) {
        isWheelZoomingRef.current = true;
        dispatch({ type: 'setIsWheelZooming', payload: true });
      }

      // Gesture settles after a short silence → triggers re-render at final scale
      if (settleTimeoutRef.current) {
        clearTimeout(settleTimeoutRef.current);
      }
      settleTimeoutRef.current = setTimeout(() => {
        isWheelZoomingRef.current = false;
        dispatch({ type: 'setIsWheelZooming', payload: false });
        settleTimeoutRef.current = null;
      }, ZOOM_SETTLE_DELAY_MS);

      // Normalize deltaY across deltaModes (0=pixels, 1=lines, 2=pages)
      const deltaY =
        e.deltaMode === 1 ? e.deltaY * WHEEL_LINE_HEIGHT : e.deltaMode === 2 ? e.deltaY * container.clientHeight : e.deltaY;

      const base = pendingScaleRef.current ?? scaleRef.current;
      zoomTo(base * Math.exp(-deltaY * WHEEL_ZOOM_SPEED), e.clientX, e.clientY);
    };

    document.addEventListener('wheel', handleWheel, { passive: false, capture: true });

    return () => {
      document.removeEventListener('wheel', handleWheel, { capture: true });
    };
  }, [containerRef, dispatch, zoomTo]);

  // Keyboard zoom shortcuts (Ctrl +/-/0) — anchored to the container center
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return true;
      if (e.key !== '+' && e.key !== '-' && e.key !== '=' && e.key !== '_' && e.key !== '0') return true;

      e.preventDefault();
      e.stopPropagation();

      // Don't hijack the anchor mid-wheel-gesture
      if (isWheelZoomingRef.current) return false;

      const current = pendingScaleRef.current ?? scaleRef.current;
      let next = current;
      if (e.key === '+' || e.key === '=') {
        next = current + KEYBOARD_ZOOM_STEP;
      } else if (e.key === '-' || e.key === '_') {
        next = current - KEYBOARD_ZOOM_STEP;
      } else if (e.key === '0') {
        next = RESET_ZOOM_SCALE;
      }

      if (next !== current) {
        zoomTo(next);
      }

      return false;
    };

    document.addEventListener('keydown', handleKeyDown, { capture: true });

    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [zoomTo]);

  // Pinch zoom — same continuous model. Each move dispatches a scale anchored
  // to the midpoint between fingers; the re-render happens on gesture end.
  const pinchBind = usePinch(
    ({ offset: [scaleOffset], origin, event, first, last, memo }) => {
      if (!pinchEnabledRef.current || !containerRef.current) return memo;
      if (event) {
        event.preventDefault();
      }

      // scaleOffset is relative to the gesture start (1.0 initially) —
      // remember the effective scale at that moment to get absolute targets
      const m = memo ?? { initialScale: pendingScaleRef.current ?? scaleRef.current };

      if (first && !isPinchZoomingRef.current) {
        isPinchZoomingRef.current = true;
        dispatch({ type: 'setIsPinchZooming', payload: true });
      }

      zoomTo(m.initialScale * scaleOffset, origin[0], origin[1]);

      if (last) {
        isPinchZoomingRef.current = false;
        dispatch({ type: 'setIsPinchZooming', payload: false });
      }

      return m;
    },
    {
      scaleBounds: { min: MIN_ZOOM_SCALE, max: MAX_ZOOM_SCALE },
      rubberband: true,
      preventDefault: true,
      enabled: pinchEnabled,
    },
  );

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
      if (settleTimeoutRef.current) {
        clearTimeout(settleTimeoutRef.current);
      }
    };
  }, []);

  return { pinchBind, zoomTo };
};
