import { type KeyboardEvent, useEffect, useRef, useState } from 'react';

import { ChevronLeftIcon, ChevronRightIcon } from '../Icons';

import classes from './PagesControl.module.scss';

interface PagesControlProps {
  compareMode: 'none' | 'diff' | 'sideBySide';
  comparePage?: number | null;
  currentPage: number;
  onComparePageChange?: (pageNumber: number) => void;
  onPageChange?: (pageNumber: number) => void;
  totalComparePages?: number;
  totalPages: number;
}

const DEBOUNCE_TIME = 1000;

export const PagesControl = (props: PagesControlProps) => {
  const { currentPage, totalPages, onPageChange, compareMode, comparePage, totalComparePages = 0, onComparePageChange } = props;

  const [pageInputValue, setPageInputValue] = useState<string>(currentPage.toString());
  const mainPageDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  const [comparePageInputValue, setComparePageInputValue] = useState<string>(comparePage ? comparePage.toString() : '');
  const comparePageDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  // `null` means the current page has no counterpart in the compare document
  const comparePageLabel = comparePage === null ? '—' : (comparePage?.toString() ?? '');

  useEffect(() => {
    setPageInputValue(currentPage.toString());
  }, [currentPage]);

  const navigateToEnteredPage = () => {
    const pageNumber = Number.parseInt(pageInputValue, 10);
    if (pageNumber && pageNumber >= 1 && pageNumber <= totalPages && onPageChange) {
      onPageChange(pageNumber);
    } else {
      setPageInputValue(currentPage.toString());
    }
  };

  useEffect(() => {
    if (pageInputValue === currentPage.toString()) return;
    if (mainPageDebounceTimerRef.current) clearTimeout(mainPageDebounceTimerRef.current);
    mainPageDebounceTimerRef.current = setTimeout(() => {
      const pageNumber = Number.parseInt(pageInputValue, 10);
      if (pageNumber && pageNumber >= 1 && pageNumber <= totalPages && onPageChange) {
        onPageChange(pageNumber);
      } else {
        setPageInputValue(currentPage.toString());
      }
    }, DEBOUNCE_TIME);
    return () => {
      if (mainPageDebounceTimerRef.current) clearTimeout(mainPageDebounceTimerRef.current);
    };
  }, [pageInputValue, currentPage, totalPages, onPageChange]);

  const handlePageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/[^0-9]/g, '');
    setPageInputValue(value);
  };

  const handlePageInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (mainPageDebounceTimerRef.current) clearTimeout(mainPageDebounceTimerRef.current);
      navigateToEnteredPage();
    }
  };

  useEffect(() => {
    setComparePageInputValue(comparePageLabel);
  }, [comparePageLabel]);

  const navigateToEnteredComparePage = () => {
    const pageNumber = Number.parseInt(comparePageInputValue, 10);
    if (pageNumber && pageNumber >= 1 && pageNumber <= totalComparePages && onComparePageChange) {
      onComparePageChange(pageNumber);
    } else {
      setComparePageInputValue(comparePageLabel);
    }
  };

  useEffect(() => {
    if (!onComparePageChange || comparePageInputValue === comparePageLabel) return;

    if (comparePageDebounceTimerRef.current) clearTimeout(comparePageDebounceTimerRef.current);
    comparePageDebounceTimerRef.current = setTimeout(() => {
      const pageNumber = Number.parseInt(comparePageInputValue, 10);
      if (pageNumber && pageNumber >= 1 && pageNumber <= totalComparePages && onComparePageChange) {
        onComparePageChange(pageNumber);
      } else {
        setComparePageInputValue(comparePageLabel);
      }
    }, DEBOUNCE_TIME);
    return () => {
      if (comparePageDebounceTimerRef.current) clearTimeout(comparePageDebounceTimerRef.current);
    };
  }, [comparePageInputValue, comparePageLabel, totalComparePages, onComparePageChange]);

  const handleComparePageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.replace(/[^0-9]/g, '');
    setComparePageInputValue(value);
  };

  const handleComparePageInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (comparePageDebounceTimerRef.current) clearTimeout(comparePageDebounceTimerRef.current);
      navigateToEnteredComparePage();
    }
  };

  const goToPreviousPage = () => {
    if (currentPage > 1 && onPageChange) {
      onPageChange(currentPage - 1);
    }
  };

  const goToNextPage = () => {
    if (currentPage < totalPages && onPageChange) {
      onPageChange(currentPage + 1);
    }
  };

  return (
    <div className={classes.pageControls}>
      <button className={classes.pageButton} disabled={currentPage <= 1} onClick={goToPreviousPage} title='Предыдущая страница'>
        <ChevronLeftIcon />
      </button>
      <div className={classes.pageInputContainer}>
        <div className={classes.pageCounter}>
          <input
            aria-label='Current main page'
            className={classes.pageInput}
            onBlur={() => {
              if (mainPageDebounceTimerRef.current) clearTimeout(mainPageDebounceTimerRef.current);
              navigateToEnteredPage();
            }}
            onChange={handlePageInputChange}
            onKeyDown={handlePageInputKeyDown}
            title='Введите номер основной страницы'
            type='text'
            value={pageInputValue}
          />
          <span>/{totalPages}</span>
        </div>
        {/* Show compare page input only if a compare mode is active */}
        {compareMode !== 'none' && (
          <>
            <span className={classes.pageSeparator}>vs</span>
            <div className={classes.pageCounter}>
              <input
                aria-label='Current comparison page'
                className={classes.pageInput}
                disabled={!onComparePageChange}
                onBlur={() => {
                  if (comparePageDebounceTimerRef.current) clearTimeout(comparePageDebounceTimerRef.current);
                  navigateToEnteredComparePage();
                }}
                onChange={handleComparePageInputChange}
                onKeyDown={handleComparePageInputKeyDown}
                title='Введите номер страницы для сравнения'
                type='text'
                value={comparePageInputValue}
              />
              <span>/{totalComparePages > 0 ? totalComparePages : '?'}</span>
            </div>
          </>
        )}
      </div>
      <button
        className={classes.pageButton}
        disabled={currentPage >= totalPages}
        onClick={goToNextPage}
        title='Следующая страница'>
        <ChevronRightIcon />
      </button>
    </div>
  );
};
