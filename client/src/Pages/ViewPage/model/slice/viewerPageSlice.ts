import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { generateUUID } from '@/shared/utils';
import type { Drawing } from '@/widgets/Viewer';

import { VIEWER_PAGE_SLICE_NAME, type ViewerPageSchema } from '../types/ViewerPageSchema';

const initialState: ViewerPageSchema = {
  drawings: [],
};

const viewerPageSlice = createSlice({
  name: VIEWER_PAGE_SLICE_NAME,
  initialState: initialState,
  reducers: {
    setDrawings(state, action: PayloadAction<Drawing[]>) {
      state.drawings = action.payload;
    },
    addDrawing(state, action: PayloadAction<Omit<Drawing, 'id'>>) {
      state.drawings.push({ ...action.payload, id: generateUUID() } as Drawing);
    },
    clearDrawings(state) {
      state.drawings = [];
    },
  },
});

export const { reducer: viewerPageReducer } = viewerPageSlice;
export const viewerPageActions = {
  ...viewerPageSlice.actions,
};
