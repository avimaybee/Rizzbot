import { useEffect } from "react";

const SHARE_DB_NAME = "rizzbot-share-db";
const SHARE_STORE = "shares";

interface SharedPayload {
  files: File[];
  text: string;
}

async function readSharedFromIdb(token: string): Promise<SharedPayload | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(SHARE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(SHARE_STORE)) {
          req.result.createObjectStore(SHARE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rec = await new Promise<any>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      const store = tx.objectStore(SHARE_STORE);
      const getReq = store.get(token);
      getReq.onsuccess = () => {
        if (getReq.result) store.delete(token);
        resolve(getReq.result || null);
      };
      getReq.onerror = () => reject(getReq.error);
    });
    db.close();
    if (rec && rec.expires > Date.now()) {
      return {
        files: Array.isArray(rec.files) ? rec.files.filter((f: unknown): f is File => f instanceof File) : [],
        text: typeof rec.text === "string" ? rec.text : "",
      };
    }
  } catch { /* ignore */ }
  return null;
}

function readShareToken(): { token: string; cleanUrl: string } | null {
  const url = new URL(window.location.href);
  const queryToken = url.searchParams.get("shared");
  if (queryToken) {
    url.searchParams.delete("shared");
    return { token: queryToken, cleanUrl: url.pathname + url.search + url.hash };
  }
  if (url.hash.startsWith("#share=")) {
    return { token: url.hash.slice(7), cleanUrl: url.pathname + url.search };
  }
  return null;
}

/**
 * Claims screenshots (and optional caption text) shared directly into Rizzbot
 * from Android's native Share Sheet, preserving exact selection order even
 * across cold-start Service Worker restarts.
 */
export function useSharedScreenshots(args: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
  onText?: (text: string) => void;
  onError: (message: string) => void;
}) {
  const { disabled, onFiles, onText, onError } = args;

  useEffect(() => {
    if (disabled) return;
    const found = readShareToken();
    if (!found) return;
    const { token, cleanUrl } = found;

    let cancelled = false;
    let settled = false;
    const finish = (payload: SharedPayload) => {
      if (settled || cancelled) return;
      settled = true;
      window.history.replaceState(window.history.state, "", cleanUrl);
      if (payload.files.length) onFiles(payload.files);
      if (payload.text && onText) onText(payload.text);
      if (!payload.files.length && !payload.text) {
        onError("Couldn’t open that share. Attach up to 10 screenshots here.");
      }
    };

    const run = async () => {
      if (!token || token === "invalid") {
        finish({ files: [], text: "" });
        return;
      }
      // 1. Try IndexedDB directly first — works immediately even before SW claims the client on cold launch!
      const direct = await readSharedFromIdb(token);
      if (direct && (direct.files.length || direct.text)) {
        finish(direct);
        return;
      }
      // 2. Fall back to Service Worker MessageChannel (handles memory-only isolate fallback)
      try {
        const reg = await Promise.race([
          navigator.serviceWorker?.ready,
          new Promise<undefined>((r) => setTimeout(() => r(undefined), 2500)),
        ]);
        const worker = navigator.serviceWorker?.controller || reg?.active;
        if (!worker) {
          finish({ files: [], text: "" });
          return;
        }
        const channel = new MessageChannel();
        const timer = window.setTimeout(() => {
          channel.port1.close();
          finish({ files: [], text: "" });
        }, 3500);
        channel.port1.onmessage = (event) => {
          window.clearTimeout(timer);
          channel.port1.close();
          const data = event.data;
          if (Array.isArray(data)) {
            finish({ files: data, text: "" });
          } else if (data && typeof data === "object") {
            finish({
              files: Array.isArray(data.files) ? data.files : [],
              text: typeof data.text === "string" ? data.text : "",
            });
          } else {
            finish({ files: [], text: "" });
          }
        };
        worker.postMessage({ type: "claim-screenshots", token }, [channel.port2]);
      } catch {
        finish({ files: [], text: "" });
      }
    };

    // Defer slightly so React StrictMode's dev double-invoke doesn't consume the one-time token twice.
    const kickoff = window.setTimeout(() => void run(), 0);
    return () => {
      cancelled = true;
      window.clearTimeout(kickoff);
    };
  }, [disabled]);
}
