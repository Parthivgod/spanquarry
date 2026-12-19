import DashboardController from './components/DashboardController';
import { DashboardProvider } from './state/DashboardContext';
import './components/AgentNode.css';
import './App.css';

export default function App() {
  return (
    <DashboardProvider>
      <DashboardController />
    </DashboardProvider>
  );
}
