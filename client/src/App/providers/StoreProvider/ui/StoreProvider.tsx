import type { ReducersMapObject } from '@reduxjs/toolkit';
import type { PropsWithChildren } from 'react';
import { Provider } from 'react-redux';

import type { DeepPartial } from '@/shared/helpers';

import type { StateSchema } from '../config/StateSchema';
import { createReduxStore } from '../config/store';

interface StoreProviderProps {
  asyncReducers?: DeepPartial<ReducersMapObject<StateSchema>>;
  initialState?: StateSchema;
}

export const StoreProvider = (props: PropsWithChildren<StoreProviderProps>) => {
  const { children, initialState, asyncReducers } = props;
  const store = createReduxStore(initialState, asyncReducers as ReducersMapObject<StateSchema>);
  return <Provider store={store}>{children}</Provider>;
};
