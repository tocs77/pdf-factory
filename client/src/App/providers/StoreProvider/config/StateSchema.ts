import type { Action, EnhancedStore, Reducer, ReducersMapObject } from '@reduxjs/toolkit';
import type { AxiosInstance } from 'axios';
import type { NavigateFunction } from 'react-router';

import { VIEWER_PAGE_SLICE_NAME, type ViewerPageSchema } from '@/Pages/ViewPage';
import { rtkApi } from '@/shared/api';
import type { OptionalRecord } from '@/shared/helpers';

export interface StateSchema {
  [rtkApi.reducerPath]: ReturnType<typeof rtkApi.reducer>;
  [VIEWER_PAGE_SLICE_NAME]: ViewerPageSchema;
  // Async reducers
}

export type StateSchemaKey = keyof StateSchema;

export interface ReduxStoreWithManager extends EnhancedStore<StateSchema> {
  reducerManager: ReducerManager;
}
export type MountedReducers = OptionalRecord<StateSchemaKey, boolean>;

export interface ReducerManager {
  add: (key: StateSchemaKey, reducer: Reducer) => void;

  getMountedReducers: () => MountedReducers;
  getReducerMap: () => ReducersMapObject<StateSchema>;
  reduce: (state: StateSchema, action: Action) => StateSchema;
  remove: (key: StateSchemaKey) => void;
}

export interface ThunkExtraArg {
  api?: AxiosInstance;
  navigate?: NavigateFunction;
}

export interface ThunkConfig<T> {
  extra: ThunkExtraArg;
  rejectValue: T;
  state: StateSchema;
}
