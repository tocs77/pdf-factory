import { memo, useEffect } from 'react';

import { classNames } from '../../utils/classNames';
import { usePageVisibility } from '../ViewPage/hooks/usePageVisibility';

import classes from '../ViewPage/ViewPage.module.scss';

interface LazyPagePlaceholderProps {
  className?: string;
  defaultPageSize: { width: number; height: number } | null;
  distanceToCurrent: number;
  id: string;
  isSelected: boolean;
  onBecameVisible?: (pageNumber: number) => void;
  onRequestPage?: (pageNumber: number) => void;
  pageNumber: number;
  rotation: number;
  scale: number;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
}

// Stand-in for a page whose PDFPageProxy hasn't been lazily resolved yet.
// Keeps the DOM node + layout size so scroll metrics and page navigation work
// exactly as for a rendered page, requests its proxy when it approaches the
// viewport, and keeps currentPage tracking alive while scrolling across
// unloaded pages.
const LazyPagePlaceholderComponent = (props: LazyPagePlaceholderProps) => {
  const {
    pageNumber,
    defaultPageSize,
    scale,
    rotation,
    id,
    className,
    onBecameVisible,
    onRequestPage,
    distanceToCurrent,
    isSelected,
    scrollContainerRef,
  } = props;

  const { containerRef, inView, isCentered } = usePageVisibility({ pageNumber, scrollContainerRef });

  // Resolve the page proxy as it approaches the viewport
  useEffect(() => {
    if (inView || isSelected || distanceToCurrent <= 2) {
      onRequestPage?.(pageNumber);
    }
  }, [inView, isSelected, distanceToCurrent, pageNumber, onRequestPage]);

  // No bitmap to wait for — report as soon as the placeholder is centered so
  // currentPage tracking keeps working while scrolling across unloaded pages
  useEffect(() => {
    if (isCentered) {
      onBecameVisible?.(pageNumber);
    }
  }, [isCentered, pageNumber, onBecameVisible]);

  const rotated = rotation === 90 || rotation === 270;
  const width = defaultPageSize ? Math.floor((rotated ? defaultPageSize.height : defaultPageSize.width) * scale) : 0;
  const height = defaultPageSize ? Math.floor((rotated ? defaultPageSize.width : defaultPageSize.height) * scale) : 0;

  return (
    <div className={classNames(classes.pageContainer, {}, [className])} data-page-number={pageNumber} id={id} ref={containerRef}>
      <div className={classes.page}>
        <div className={classes.canvasWrapper} style={{ width, height }} />
      </div>
    </div>
  );
};

export const LazyPagePlaceholder = memo(LazyPagePlaceholderComponent);
