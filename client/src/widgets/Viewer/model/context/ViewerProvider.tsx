import type React from 'react';
import { type ReactNode, useEffect, useMemo, useReducer, useRef } from 'react';

import { restoreViewerState, saveViewerState } from '../utils/persistViewerState';
import { initialViewerState, ViewerContext, viewerReducer } from './viewerContext';

interface ViewerProviderProps {
  children: ReactNode;
  initialDrawingColor?: string;
  initialDrawingLineWidth?: number;
}

export const ViewerProvider: React.FC<ViewerProviderProps> = ({ children, initialDrawingColor, initialDrawingLineWidth }) => {
  // Restore persisted state from localStorage
  const persistedState = useMemo(() => restoreViewerState(), []);

  // Create an initial state that overrides defaults with provided props and persisted state
  const customInitialState = {
    ...initialViewerState,
    ...persistedState, // Apply persisted state first
    ...(initialDrawingColor && { drawingColor: initialDrawingColor }),
    ...(initialDrawingLineWidth && { drawingLineWidth: initialDrawingLineWidth }),
  };

  const [state, dispatch] = useReducer(viewerReducer, customInitialState);

  // Memoize the context value — a fresh {state, dispatch} object each render
  // would re-render every consumer even when state hasn't changed
  const contextValue = useMemo(() => ({ state, dispatch }), [state]);

  // Track previous drawing menu position to avoid unnecessary saves
  const prevDrawingMenuPositionRef = useRef(state.drawingMenuPosition);

  // Save state to localStorage whenever persisted attributes change
  useEffect(() => {
    const positionChanged =
      prevDrawingMenuPositionRef.current.x !== state.drawingMenuPosition.x ||
      prevDrawingMenuPositionRef.current.y !== state.drawingMenuPosition.y;

    if (positionChanged) {
      saveViewerState(state);
      prevDrawingMenuPositionRef.current = state.drawingMenuPosition;
    }
  }, [state]);

  return <ViewerContext.Provider value={contextValue}>{children}</ViewerContext.Provider>;
};
