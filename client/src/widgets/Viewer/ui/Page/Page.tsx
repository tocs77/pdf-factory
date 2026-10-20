import type { PDFPageProxy } from 'pdfjs-dist';
import { useCallback, useContext, useEffect, useRef } from 'react';

import { ViewerContext } from '../../model/context/viewerContext';
import type { Drawing } from '../../model/types/Drawings';
import { ComparePageDiff } from '../ComparePageDiff/ComparePageDiff';
import { ComparePageSideBySide } from '../ComparePageSideBySide/ComparePageSideBySide';
import { ViewPage } from '../ViewPage/ViewPage';
import { LazyPagePlaceholder } from './LazyPagePlaceholder';

interface PageProps {
  className?: string;
  compareMode?: 'sideBySide' | 'diff' | 'none';
  comparePage?: PDFPageProxy | null;
  defaultPageSize?: { width: number; height: number } | null;
  drawingCreated: (drawing: Omit<Drawing, 'id'>) => void;
  drawings: Drawing[];
  mobile: boolean;
  onDrawingClicked?: (id: string) => void;
  onRequestPage?: (pageNumber: number) => void;
  page: PDFPageProxy | null;
  pageNumber: number;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
}

export const Page = (props: PageProps) => {
  const {
    page,
    pageNumber,
    compareMode = 'none',
    comparePage = null,
    drawings,
    drawingCreated,
    onDrawingClicked,
    onRequestPage,
    defaultPageSize = null,
    className,
    mobile,
    scrollContainerRef,
  } = props;

  const { state, dispatch } = useContext(ViewerContext);
  const { currentPage, pageRotations, scale, drawingMode, currentDrawingPage, isPinchZooming, isWheelZooming } = state;

  // Ref to track whether this is the current visible page to avoid infinite rerenders
  const isCurrentlyVisibleRef = useRef(false);

  // Track rotation changes
  const prevRotationRef = useRef(pageRotations[pageNumber] || 0);
  const rotationChangedRef = useRef(false);
  const rotationStabilizationTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Derived primitive props — memoized children only re-render when the values
  // they actually use change (e.g. a distant page doesn't care that
  // currentPage moved from 10 to 11)
  const rotation = pageRotations[pageNumber] || 0;
  const isZooming = isPinchZooming || isWheelZooming;
  const isSelected = currentPage === pageNumber;
  const distanceToCurrent = Math.abs(currentPage - pageNumber);

  // Update rotation tracking
  useEffect(() => {
    const currentRotation = pageRotations[pageNumber] || 0;
    const prevRotation = prevRotationRef.current;

    if (currentRotation !== prevRotation) {
      rotationChangedRef.current = true;
      prevRotationRef.current = currentRotation;

      // Clear any existing timer
      if (rotationStabilizationTimerRef.current) {
        clearTimeout(rotationStabilizationTimerRef.current);
      }

      // Set a timer to reset the rotation changed flag after 1 second
      rotationStabilizationTimerRef.current = setTimeout(() => {
        rotationChangedRef.current = false;
        rotationStabilizationTimerRef.current = null;
      }, 1000);
    }

    return () => {
      if (rotationStabilizationTimerRef.current) {
        clearTimeout(rotationStabilizationTimerRef.current);
      }
    };
  }, [pageNumber, pageRotations]);

  // Internal handler for when a page becomes visible
  const handlePageBecameVisible = useCallback(
    (visiblePageNumber: number) => {
      // Don't update current page if this page has recently had its rotation changed
      if (visiblePageNumber === pageNumber && rotationChangedRef.current) {
        return;
      }

      // If another page becomes visible after a page rotation, ignore it for a brief period
      // This prevents the wrong page from becoming the current page during rotation layout changes
      const isAnyPageRotating = Object.keys(pageRotations).some((key) => {
        const pageNum = Number.parseInt(key, 10);
        return pageNum !== pageNumber && pageRotations[pageNum] !== prevRotationRef.current;
      });

      if (isAnyPageRotating) {
        return;
      }

      // Only update context if this page isn't already the current page
      // This prevents infinite rerenders
      if (visiblePageNumber === pageNumber && !isCurrentlyVisibleRef.current) {
        isCurrentlyVisibleRef.current = true;
        dispatch({ type: 'setCurrentPage', payload: visiblePageNumber });
      } else if (visiblePageNumber !== pageNumber && isCurrentlyVisibleRef.current) {
        isCurrentlyVisibleRef.current = false;
      }
    },
    [pageNumber, pageRotations, dispatch],
  );

  // Reset visibility status when currentPage changes externally
  useEffect(() => {
    isCurrentlyVisibleRef.current = currentPage === pageNumber;
  }, [currentPage, pageNumber]);

  // Stabilize callback props — callers may pass fresh function identities each
  // render, which would defeat memoization on the page components
  const drawingCreatedRef = useRef(drawingCreated);
  drawingCreatedRef.current = drawingCreated;
  const stableDrawingCreated = useCallback((drawing: Omit<Drawing, 'id'>) => drawingCreatedRef.current(drawing), []);

  const onDrawingClickedRef = useRef(onDrawingClicked);
  onDrawingClickedRef.current = onDrawingClicked;
  const stableOnDrawingClicked = useCallback((id: string) => onDrawingClickedRef.current?.(id), []);

  const pageKey = `page-${pageNumber}`;
  const pageId = `pdf-page-${pageNumber}`;

  // Page proxy not resolved yet (large-document lazy loading) — render a
  // correctly-sized placeholder that keeps scroll metrics and currentPage
  // tracking, and requests its proxy as it approaches the viewport
  if (!page) {
    return (
      <LazyPagePlaceholder
        className={className}
        defaultPageSize={defaultPageSize}
        distanceToCurrent={distanceToCurrent}
        id={pageId}
        isSelected={isSelected}
        key={pageKey}
        onBecameVisible={handlePageBecameVisible}
        onRequestPage={onRequestPage}
        pageNumber={pageNumber}
        rotation={rotation}
        scale={scale}
        scrollContainerRef={scrollContainerRef}
      />
    );
  }

  // Side-by-Side Compare Mode
  if (compareMode === 'sideBySide') {
    return (
      <ComparePageSideBySide
        className={className}
        comparePage={comparePage}
        id={pageId}
        isZooming={isZooming}
        key={pageKey}
        onBecameVisible={handlePageBecameVisible}
        page={page}
        pageNumber={pageNumber}
        rotation={rotation}
        scale={scale}
      />
    );
  }

  // Overlay Compare Mode
  if (compareMode === 'diff') {
    return (
      <ComparePageDiff
        className={className}
        comparePage={comparePage}
        comparisonColor='#0000FF'
        id={pageId}
        isZooming={isZooming}
        key={pageKey}
        mainColor='#FF0000'
        onBecameVisible={handlePageBecameVisible}
        page={page}
        pageNumber={pageNumber}
        rotation={rotation}
        scale={scale}
      />
    );
  }

  // Normal page rendering
  return (
    <ViewPage
      className={className}
      currentDrawingPage={currentDrawingPage}
      distanceToCurrent={distanceToCurrent}
      drawingMode={drawingMode}
      drawings={drawings}
      id={pageId}
      isSelected={isSelected}
      isZooming={isZooming}
      key={pageKey}
      mobile={mobile}
      onBecameVisible={handlePageBecameVisible}
      onDrawingClicked={stableOnDrawingClicked}
      onDrawingCreated={stableDrawingCreated}
      page={page}
      pageNumber={pageNumber}
      rotation={rotation}
      scale={scale}
      scrollContainerRef={scrollContainerRef}
    />
  );
};
