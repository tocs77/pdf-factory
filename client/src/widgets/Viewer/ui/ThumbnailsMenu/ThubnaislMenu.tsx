import type { PDFPageProxy } from 'pdfjs-dist';

import { PagesControl } from '../PagesControl/PagesControl';
import { Thumbnail } from '../Thumbnail/Thumbnail';

import classes from './ThumbnailsMenu.module.scss';

interface ThumbnailsMenuProps {
  compareMode: 'none' | 'diff' | 'sideBySide';
  comparePage?: number | null;
  currentPage: number;
  onComparePageChange?: (pageNumber: number) => void;
  onPageChange?: (pageNumber: number) => void;
  onRequestPage?: (pageNumber: number) => void;
  onThumbnailClick: (pageNumber: number) => void;
  pages: (PDFPageProxy | null)[];
  totalComparePages?: number;
  totalPages?: number;
}

export const ThumbnailsMenu = ({
  pages,
  currentPage,
  onThumbnailClick,
  totalPages = 0,
  onPageChange,
  compareMode,
  comparePage,
  totalComparePages = 0,
  onComparePageChange,
  onRequestPage,
}: ThumbnailsMenuProps) => {
  return (
    <div className={classes.thumbnailsContainer}>
      <PagesControl
        compareMode={compareMode}
        comparePage={comparePage}
        currentPage={currentPage}
        onComparePageChange={onComparePageChange}
        onPageChange={onPageChange}
        totalComparePages={totalComparePages}
        totalPages={totalPages}
      />
      {pages.map((page, index) => (
        <Thumbnail
          isSelected={currentPage === index + 1}
          key={`thumbnail-${index + 1}`}
          onClick={() => onThumbnailClick(index + 1)}
          onRequestPage={onRequestPage}
          page={page}
          pageNumber={index + 1}
        />
      ))}
    </div>
  );
};
