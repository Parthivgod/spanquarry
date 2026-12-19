import { createContext, useContext, useReducer, type Dispatch, type ReactNode } from 'react';
import {
  dashboardReducer,
  initialDashboardState,
  type DashboardAction,
  type DashboardState,
} from './dashboardState';

type DashboardContextValue = {
  state: DashboardState;
  dispatch: Dispatch<DashboardAction>;
};

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function DashboardProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(dashboardReducer, initialDashboardState);
  return <DashboardContext.Provider value={{ state, dispatch }}>{children}</DashboardContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useDashboardState(): DashboardContextValue {
  const context = useContext(DashboardContext);
  if (!context) throw new Error('useDashboardState must be used inside DashboardProvider');
  return context;
}
