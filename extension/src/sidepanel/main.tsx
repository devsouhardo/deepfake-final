import './theme-boot';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './theme.css';
import './sidepanel.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
