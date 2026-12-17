import { authenticatedFetch } from "./authHeaders";
import { getAuthHeaders } from './authHeaders';
import { isR2MediaKey } from '../app/utils/imageOptimize';

const blobUrlCache = new Map<string, string>();
let cacheGeneration = 0;
const lastUpload = new Map<string, string>();

// Reuse only the latest accepted batch. An account change invalidates even
// uploads that were still in flight when the old cache was cleared.
export function cacheAfterUpload(images: UploadableImage[]) {
  const generation = cacheGeneration;
  return (keys: string[]) => {
    if (generation !== cacheGeneration || keys.length !== images.length || !keys.length) return;
    lastUpload.clear();
    keys.forEach((key, index) => {
      const image = images[index];
      if (isR2MediaKey(key) && /^image\/(?:png|jpeg|webp)$/i.test(image.mimeType)) {
        lastUpload.set(key, `data:${image.mimeType};base64,${image.data}`);
      }
    });
  };
}
const inflightRequests = new Map<string, Promise<string>>();

export interface UploadableImage {
  data: string;
  mimeType: string;
}

/**
 * Uploads 1-10 compressed screenshots to Cloudflare R2 (/api/media).
 * Throws when R2 is unavailable so callers can save a text-only history entry
 * instead of silently embedding inline data URLs in D1.
 */
export async function uploadQuickImagesToR2(
  images: UploadableImage[]
): Promise<string[]> {
  if (images.length === 0) return [];

  const cache = cacheAfterUpload(images);
  const authHeaders = await getAuthHeaders();
  const res = await authenticatedFetch('/api/media', {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      images: images.slice(0, 10).map((img) => ({
        data: img.data,
        mimeType: img.mimeType,
      })),
    }),
  });

  if (!res.ok) {
    throw new Error(`R2 upload returned HTTP ${res.status}`);
  }

  const data = (await res.json()) as { keys?: string[] };
  if (Array.isArray(data.keys) && data.keys.length === images.length) {
    cache(data.keys);
    return data.keys;
  }
  throw new Error('R2 upload returned mismatched key count');
}

/**
 * Resolves either an R2 key ("r2:quick/uid/...") or a legacy base64 string into a renderable img src.
 */
export async function resolveMediaUrl(srcOrKey: string): Promise<string> {
  if (!srcOrKey) return '';

  if (!isR2MediaKey(srcOrKey)) {
    if (srcOrKey.startsWith('data:') || srcOrKey.startsWith('blob:') || srcOrKey.startsWith('http')) {
      return srcOrKey;
    }
    return `data:image/jpeg;base64,${srcOrKey}`;
  }

  const cached = lastUpload.get(srcOrKey) || blobUrlCache.get(srcOrKey);
  if (cached) return cached;

  const existingInflight = inflightRequests.get(srcOrKey);
  if (existingInflight) return existingInflight;

  const generation = cacheGeneration;
  const promise = (async () => {
    try {
      const authHeaders = await getAuthHeaders();
      const res = await authenticatedFetch(`/api/media?key=${encodeURIComponent(srcOrKey)}`, {
        method: 'GET',
        headers: authHeaders,
      });
      if (!res.ok) {
        throw new Error(`GET /api/media failed (${res.status})`);
      }
      const blob = await res.blob();
      if (generation !== cacheGeneration) throw new Error("account_changed");
      const objectUrl = URL.createObjectURL(blob);
      blobUrlCache.set(srcOrKey, objectUrl);
      return objectUrl;
    } finally {
      if (generation === cacheGeneration) inflightRequests.delete(srcOrKey);
    }
  })();

  inflightRequests.set(srcOrKey, promise);
  return promise;
}

export function revokeCachedMediaUrls(): void {
  cacheGeneration++;
  lastUpload.clear();
  inflightRequests.clear();
  for (const url of blobUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  blobUrlCache.clear();
}
