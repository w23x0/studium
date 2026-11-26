import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { LoginGate } from './components/login.tsx';
import { initTheme } from './theme.ts';
import { initTextSize } from './text-size.ts';
import '@fontsource-variable/dm-sans';
import './styles.css';

initTheme();
initTextSize();
const el = document.getElementById('root');
if (!el) throw new Error('页面缺 #root');
createRoot(el).render(
  <StrictMode>
    <LoginGate>
      <App />
    </LoginGate>
  </StrictMode>,
);
