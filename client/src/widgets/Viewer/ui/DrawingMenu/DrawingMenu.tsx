import { useContext } from 'react';

import { DraggableDialog } from '@/shared/UI/DraggableDialog';

import { ViewerContext } from '../../model/context/viewerContext';
import type { DrawingMode } from '../../model/types/viewerSchema';
import { isLightColor } from '../../utils/textToolUtils';

import styles from './DrawingMenu.module.scss';

export const DrawingMenu = () => {
  const { state, dispatch } = useContext(ViewerContext);
  const { drawingMode, drawingColor, drawingLineWidth, drawingOpacity, drawingMenuPosition } = state;

  // Don't need to check visibility as the parent component (Viewer) handles this
  if (drawingMode === 'none') {
    return null;
  }

  // Check if we're in a selection-only mode
  const onlyDoneModes: DrawingMode[] = ['image'];
  const onlyColorModes: DrawingMode[] = ['rectSelection', 'pinSelection', 'drawArea', 'ruler', 'extensionLine'];
  const autoFinishModes: DrawingMode[] = ['rectSelection', 'pinSelection', 'drawArea'];
  const isOnlyDoneMode = onlyDoneModes.includes(drawingMode);
  const isOnlyColorMode = onlyColorModes.includes(drawingMode);
  const isAutoFinishMode = autoFinishModes.includes(drawingMode);

  // Check if we're in textArea mode
  const isTextAreaMode = drawingMode === 'textArea';

  const handleFinishClick = () => {
    dispatch({ type: 'requestFinishDrawing', payload: true });
    // Reset the request flag after a short delay
    setTimeout(() => {
      dispatch({ type: 'requestFinishDrawing', payload: false });
    }, 100);
  };

  const handleCancelClick = () => {
    dispatch({ type: 'requestCancelDrawing', payload: true });
    // Reset the request flag after a short delay
    setTimeout(() => {
      dispatch({ type: 'requestCancelDrawing', payload: false });
    }, 100);
  };

  const changeDrawingColor = (color: string) => {
    dispatch({ type: 'setDrawingColor', payload: color });
  };

  const changeLineWidth = (width: number) => {
    dispatch({ type: 'setDrawingLineWidth', payload: width });
  };

  const changeOpacity = (opacity: number) => {
    dispatch({ type: 'setDrawingOpacity', payload: opacity });
  };

  const handlePositionChange = (position: { x: number; y: number }) => {
    dispatch({ type: 'setDrawingMenuPosition', payload: position });
  };

  // Color options
  const colorOptions = ['#2196f3', '#4caf50', '#f44336', '#ff9800', '#9c27b0', '#000000'];

  // Line width options
  const lineWidthOptions = [1, 2, 3, 5, 8];

  // Opacity options: 75% transparency (0.25 opacity), 50% transparency (0.5 opacity), 25% transparency (0.75 opacity), 0% transparency (1.0 opacity - fully opaque)
  const opacityOptions = [0.25, 0.5, 0.75, 1];

  return (
    <DraggableDialog
      grabAreas={['left', 'right']}
      initialXPos={drawingMenuPosition.x}
      initialYPos={drawingMenuPosition.y}
      onPositionChange={handlePositionChange}
      resizable={false}
      showHeader={false}>
      <div className={styles.drawingMenuContainer} data-dragscroll-ignore='true'>
        <div className={styles.drawingOptions}>
          {(!isAutoFinishMode || isOnlyDoneMode) && (
            <div className={styles.actionButtons}>
              <button
                className={styles.actionButton}
                onClick={handleFinishClick}
                style={{
                  backgroundColor: drawingColor,
                  color: isLightColor(drawingColor) ? '#333' : 'white',
                }}
                title='Завершить рисование'>
                <svg
                  fill='none'
                  height='16'
                  stroke='currentColor'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                  strokeWidth='3'
                  viewBox='0 0 24 24'
                  width='16'
                  xmlns='http://www.w3.org/2000/svg'>
                  <polyline points='20 6 9 17 4 12'></polyline>
                </svg>
                <span>{'Завершить'}</span>
              </button>
              <button
                className={`${styles.actionButton} ${styles.cancelButton}`}
                onClick={handleCancelClick}
                title='Отменить рисование'>
                <svg
                  fill='none'
                  height='16'
                  stroke='currentColor'
                  viewBox='0 0 24 24'
                  width='16'
                  xmlns='http://www.w3.org/2000/svg'>
                  <line x1='18' x2='6' y1='6' y2='18'></line>
                  <line x1='6' x2='18' y1='6' y2='18'></line>
                </svg>
                <span>Отмена</span>
              </button>
            </div>
          )}
          {!isOnlyDoneMode && (
            <div className={styles.colorPicker}>
              <span>Цвет:</span>
              <div className={styles.colorOptions}>
                {colorOptions.map((color) => (
                  <button
                    aria-label={`Установить цвет: ${color}`}
                    className={`${styles.colorOption} ${color === drawingColor ? styles.active : ''}`}
                    key={color}
                    onClick={() => changeDrawingColor(color)}
                    style={{ backgroundColor: color }}
                    title={`Установить цвет: ${color}`}
                  />
                ))}
              </div>
            </div>
          )}
          {!isOnlyDoneMode && !isOnlyColorMode && (
            <div className={styles.lineWidthPicker}>
              <span>{isTextAreaMode ? 'Размер текста:' : 'Толщина:'}</span>
              <div className={styles.lineWidthOptions}>
                {lineWidthOptions.map((width) => (
                  <button
                    aria-label={isTextAreaMode ? `Установить размер текста: ${width}` : `Установить толщину линии: ${width}`}
                    className={`${styles.lineWidthOption} ${width === drawingLineWidth ? styles.active : ''}`}
                    key={width}
                    onClick={() => changeLineWidth(width)}
                    title={isTextAreaMode ? `Установить размер текста: ${width}` : `Установить толщину линии: ${width}`}>
                    {isTextAreaMode ? (
                      <div style={{ fontSize: `${10 + width * 2}px`, fontWeight: 'bold' }}>T</div>
                    ) : (
                      <div style={{ height: `${width}px`, width: '14px', backgroundColor: '#333' }}></div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!isOnlyDoneMode && !isOnlyColorMode && (
            <div className={styles.opacityPicker}>
              <span>Прозрачность:</span>
              <div className={styles.opacityOptions}>
                {opacityOptions.map((opacity) => {
                  const transparencyPercent = Math.round((1 - opacity) * 100);
                  return (
                    <button
                      aria-label={`Установить прозрачность: ${transparencyPercent}%`}
                      className={`${styles.opacityOption} ${opacity === drawingOpacity ? styles.active : ''}`}
                      key={opacity}
                      onClick={() => changeOpacity(opacity)}
                      title={`Установить прозрачность: ${transparencyPercent}%`}>
                      <div
                        style={{
                          width: '20px',
                          height: '16px',
                          backgroundColor: drawingColor,
                          opacity: opacity,
                          border: '1px solid #ccc',
                          borderRadius: '2px',
                        }}
                      />
                      <span style={{ fontSize: '10px', marginTop: '2px' }}>{transparencyPercent}%</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </DraggableDialog>
  );
};
