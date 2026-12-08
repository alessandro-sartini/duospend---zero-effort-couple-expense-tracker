import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { initPwaAutoUpdate } from './services/pwa-update';
import { applyThemePreference, loadThemePreference } from './services/theme';
import './index.css';

applyThemePreference(loadThemePreference());

initPwaAutoUpdate({
  swUrl: '/sw.js',
  scope: '/',
  updateViaCache: 'none',
});

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
