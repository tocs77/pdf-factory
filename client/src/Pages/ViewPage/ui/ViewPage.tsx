import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';

import {
  useCreateDrawingMutation,
  useDeleteDrawingMutation,
  useDeleteDrawingsByFileMutation,
  useGetDrawingsQuery,
} from '@/entities/Drawings';
import { useGetFileBlobUrlQuery } from '@/entities/File';
import { useAppDispatch, useAppSelector } from '@/shared/hooks';
import {
  convertDrawingDtoToDrawing,
  convertDrawingToDrawingDto,
  type Drawing,
  PdfViewer,
  type PdfViewerRef,
} from '@/widgets/Viewer';

import { viewerPageSelectors } from '../model/selectors/viewerPageSelectors';
import { viewerPageActions } from '../model/slice/viewerPageSlice';

import classes from './ViewPage.module.scss';

// Function to detect if current device is a touchscreen
const detectTouchscreen = (): boolean => {
  // Check multiple touchscreen indicators
  const hasTouchStart = 'ontouchstart' in window;
  const hasMaxTouchPoints = navigator.maxTouchPoints > 0;
  const hasPointerCoarse = window.matchMedia?.('(pointer: coarse)').matches;

  // Device is considered touchscreen if it has touch capabilities
  return hasTouchStart || hasMaxTouchPoints || hasPointerCoarse;
};

export const ViewPage = () => {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const compare = searchParams.get('compare');
  const dispatch = useAppDispatch();
  const [isMobile, setIsMobile] = useState(false);
  const { data: fileBlobUrl, isLoading } = useGetFileBlobUrlQuery(id || '');
  const { data: compareFileBlobUrl, isLoading: isCompareLoading } = useGetFileBlobUrlQuery(compare || '', { skip: !compare });
  const drawings = useAppSelector(viewerPageSelectors.getDrawings);
  const pdfViewerRef = useRef<PdfViewerRef>(null);
  const drawingsContainerRef = useRef<HTMLDivElement>(null);
  const { data } = useGetDrawingsQuery(id || '', { skip: !id });
  const [createDrawing] = useCreateDrawingMutation();
  const [deleteDrawing] = useDeleteDrawingMutation();
  const [deleteAllDrawings] = useDeleteDrawingsByFileMutation();

  // Detect touchscreen capability on component mount
  useEffect(() => {
    detectTouchscreen();
    //setIsMobile(touchscreenDetected);
    setIsMobile(isMobile);
  }, []);

  useEffect(() => {
    return () => {
      dispatch(viewerPageActions.clearDrawings());
    };
  }, [dispatch]);

  useEffect(() => {
    if (data) {
      const drawings = data.map((drawing) => convertDrawingDtoToDrawing(drawing));
      dispatch(viewerPageActions.setDrawings(drawings));
    }
  }, [data, dispatch]);

  const handleDrawingCreated = async (drawing: Omit<Drawing, 'id'>) => {
    const dto = convertDrawingToDrawingDto(drawing as Drawing, id || '');
    // Create a new object without the id property instead of using delete
    const { id: _, ...dtoWithoutId } = dto;
    await createDrawing(dtoWithoutId);
  };

  const handleDrawingClick = (drawingId: string) => {
    pdfViewerRef.current?.scrollToDraw(drawingId);
  };

  const pdfDrawingClicked = (drawingId: string) => {
    if (drawingsContainerRef.current) {
      const drawingElement = drawingsContainerRef.current.querySelector(`[data-drawing-id="${drawingId}"]`);
      if (drawingElement) {
        drawingElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };
  const deleteDrawingHandle = (drawingId: string) => {
    if (!id) return;
    deleteDrawing({ id: drawingId, fileId: id });
  };

  const deleteAllDrawingsHandle = async () => {
    if (!id) return;
    await deleteAllDrawings(id);
    dispatch(viewerPageActions.clearDrawings());
  };

  if (isLoading || isCompareLoading) return <div>Loading...</div>;
  return (
    <div className={classes.ViewPage}>
      <PdfViewer
        compareFileId={compare || undefined}
        compareUrl={compareFileBlobUrl || undefined}
        drawingCreated={handleDrawingCreated}
        drawings={drawings}
        fileId={id}
        id={id}
        isMobile={isMobile}
        onDrawingClicked={pdfDrawingClicked}
        ref={pdfViewerRef}
        url={fileBlobUrl || ''}
      />

      <div className={classes.drawings} ref={drawingsContainerRef}>
        {drawings.length > 0 && (
          <button
            className={classes.deleteAllButton}
            onClick={deleteAllDrawingsHandle}
            style={{ marginBottom: '8px' }}
            type='button'>
            Удалить все
          </button>
        )}
        {drawings.map((drawing: Drawing) => (
          <div
            aria-label={`View ${drawing.type} drawing`}
            className={classes.drawing}
            data-drawing-id={drawing.id}
            key={drawing.id}
            onClick={() => handleDrawingClick(drawing.id)}
            role='button'
            tabIndex={0}>
            <div
              aria-label='Delete drawing'
              className={classes.deleteIcon}
              onClick={(e) => {
                e.stopPropagation();
                deleteDrawingHandle(drawing.id);
              }}
              role='button'>
              <svg fill='none' height='16' viewBox='0 0 24 24' width='16' xmlns='http://www.w3.org/2000/svg'>
                <path d='M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z' fill='red' />
              </svg>
            </div>
            <img alt={drawing.type} className={classes.drawingImage} src={drawing.image} />
          </div>
        ))}
      </div>
    </div>
  );
};
