import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './app/App';

// Register the service worker for PWA offline support (production only).
// Check for a newer worker when returning to the tab so long-lived tabs do not
// keep an old shell forever (existing cache generations are retained by sw.js).
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  const askForIdlePrecache = () => {
    const send = () => {
      navigator.serviceWorker.ready
        .then((reg) => {
          // Service worker install only caches the shell; fill route chunks after startup has settled.
          (reg.active || reg.waiting)?.postMessage({ type: "PRECACHE_ASSETS" });
        })
        .catch(() => {});
    };
    const schedule = () => {
      const idle = (window as any).requestIdleCallback;
      if (typeof idle === "function") idle(send, { timeout: 4000 });
      else setTimeout(send, 1500);
    };
    setTimeout(schedule, 2500);
  };

  const registerServiceWorker = () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((registration) => {
        let lastCheck = 0;
        const checkForUpdate = () => {
          if (document.visibilityState !== "visible") return;
          const now = Date.now();
          if (now - lastCheck < 15_000) return;
          lastCheck = now;
          void registration.update().catch(() => {});
        };
        document.addEventListener("visibilitychange", checkForUpdate);
        window.addEventListener("focus", checkForUpdate);
        askForIdlePrecache();
      })
      .catch((err) => {
        console.error("Service worker registration failed:", err);
      });
  };
  if (document.readyState === "complete") registerServiceWorker();
  else window.addEventListener("load", registerServiceWorker, { once: true });
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
