import { useDispatch } from 'react-redux';

import type { AppDispatch } from '@/App/providers/StoreProvider';

export const useAppDispatch: () => AppDispatch = useDispatch;
