import { base64ToBytes } from "../json";

export const MAX_IMAGES = 10;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface ImagePart {
  mimeType: string;
  data: string;
}

export function inlineImagesToParts(inline: unknown): { parts: ImagePart[]; totalBytes: number } {
  const arr = Array.isArray(inline) ? inline.slice(0, MAX_IMAGES) : [];
  const parts: ImagePart[] = [];
  let total = 0;
  for (const im of arr) {
    if (!im || typeof im !== "object") continue;
    const dataRaw = typeof (im as any).data === "string" ? (im as any).data : "";
    if (!dataRaw) continue;
    const clean = dataRaw.includes(",") ? (dataRaw.split(",").pop() as string) : dataRaw;
    if (clean.length > 10 * 1024 * 1024) continue;
    try {
      const bytes = base64ToBytes(clean);
      total += bytes.byteLength;
      if (total > MAX_IMAGE_BYTES) break;
      const mime = (im as any).mimeType === "image/png" || (im as any).mimeType === "image/jpeg" ? (im as any).mimeType : "image/webp";
      parts.push({ mimeType: mime, data: clean });
    } catch { /* skip */ }
  }
  return { parts, totalBytes: total };
}

/**
 * Hydrate R2 image keys in exact user selection order (preserving index 0..N).
 */
export async function hydrateThreadImages(args: {
  env: any;
  uid: string;
  allocatedKeys: string[];
}): Promise<{ hydratedPartsByKey: Map<string, ImagePart>; unavailable: number }> {
  const hydratedPartsByKey = new Map<string, ImagePart>();
  let totalImageBytes = 0;
  let unavailable = 0;
  if (!args.allocatedKeys.length) return { hydratedPartsByKey, unavailable };
  const bucket = (args.env as any).RIZZBOT_MEDIA;
  if (!bucket) return { hydratedPartsByKey, unavailable: args.allocatedKeys.length };

  const loadedImages = await Promise.all(
    args.allocatedKeys.map(async (raw) => {
      const clean = raw.startsWith("r2:") ? raw.slice(3) : raw;
      if (clean.includes("..") || !(clean.startsWith(`chat/${args.uid}/`) || clean.startsWith(`quick/${args.uid}/`))) {
        return null;
      }
      try {
        const obj = await bucket.get(clean);
        if (!obj) return null;
        const buf = await obj.arrayBuffer();
        if (buf.byteLength > MAX_IMAGE_BYTES) return null;
        const bytes = new Uint8Array(buf);
        let bin = "";
        const CH = 0x8000;
        for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH));
        let mime = "image/webp";
        try {
          if ((obj as any).httpMetadata?.contentType) mime = (obj as any).httpMetadata.contentType;
        } catch { /* ignore */ }
        if (clean.endsWith(".png")) mime = "image/png";
        else if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) mime = "image/jpeg";
        return { raw, byteLength: buf.byteLength, part: { mimeType: mime, data: btoa(bin) } };
      } catch {
        return null;
      }
    }),
  );

  for (const loaded of loadedImages) {
    if (!loaded || totalImageBytes + loaded.byteLength > MAX_IMAGE_BYTES) {
      unavailable++;
      continue;
    }
    totalImageBytes += loaded.byteLength;
    hydratedPartsByKey.set(loaded.raw, loaded.part);
  }
  return { hydratedPartsByKey, unavailable };
}

/**
 * Attach hydrated R2 images onto the exact historical & current user turns so
 * the model sees multi-turn images natively in exact user selection order.
 */
export function withTurnImages(
  msgs: Array<{ role: string; content: string }>,
  hist: Array<{ role: "user" | "assistant"; text: string; imageKeys?: string[] }>,
  partsMap: Map<string, ImagePart>,
  curParts: ImagePart[],
) {
  const offset = Math.max(0, msgs.length - hist.length - 1);
  const toDataUrl = (mime: string, d: string) => (d.startsWith("data:") ? d : `data:${mime || "image/webp"};base64,${d}`);
  const toPart = (p: ImagePart) => ({ type: "image_url", image_url: { url: toDataUrl(p.mimeType, p.data) } });

  return msgs.map((m, idx) => {
    let parts: ImagePart[] = [];
    if (idx === msgs.length - 1) {
      parts = curParts;
    } else if (idx >= offset && idx < offset + hist.length) {
      const h = hist[idx - offset];
      if (h.role === "user" && h.imageKeys?.length) {
        parts = h.imageKeys.map((k) => partsMap.get(k)).filter((x): x is ImagePart => Boolean(x));
      }
    }
    if (!parts.length) return { role: m.role, content: m.content };
    const capped = parts.slice(0, MAX_IMAGES);
    const content: any[] = [];
    if (capped.length > 1) {
      capped.forEach((p, i) => {
        content.push({ type: "text", text: `Image ${i + 1} of ${capped.length}:` });
        content.push(toPart(p));
      });
    } else {
      content.push(toPart(capped[0]));
    }
    content.push({ type: "text", text: m.content });
    return { role: m.role, content };
  });
}
