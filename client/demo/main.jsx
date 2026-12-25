// The browser demo: the real pages, with a stand-in for the server that keeps everything in memory.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import App from '../src/App.jsx';
import '../src/styles.css';
import './demo.css';
import DemoGuide from './DemoGuide.jsx';
import { createDemoServer } from './demoServer.js';

const server = createDemoServer();
// The pages ask for nothing but /api, so no request leaves the browser.
window.fetch = server.fetch;
// A reload empties the memory, so an address from before would lead nowhere.
window.history.replaceState(null, '', '#/');

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <DemoGuide server={server} />
      <App />
    </HashRouter>
  </StrictMode>,
);
