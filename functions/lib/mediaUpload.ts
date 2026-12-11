import { base64ToBytes } from "./json";

export class MediaInputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Validate the entire batch before writing any objects. */
export function decodeImageUpload(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 10) throw new MediaInputError("Choose up to 10 images.");
  return raw.map((image, index) => {
    if (!image || typeof image.data !== "string" || !image.data.trim()) throw new MediaInputError(`Image ${index + 1} is empty.`);
    if (image.data.length > 2_800_000) throw new MediaInputError("Images must be under 2MB compressed.", 413);
    let bytes: Uint8Array;
    try { bytes = base64ToBytes(image.data); } catch { throw new MediaInputError(`Image ${index + 1} is invalid.`); }
    if (!bytes.length) throw new MediaInputError(`Image ${index + 1} is empty.`);
    if (bytes.length > 2 * 1024 * 1024) throw new MediaInputError("Images must be under 2MB compressed.", 413);
    const mimeType = image.mimeType || image.data.match(/^data:([^;]+);base64,/)?.[1] || "image/webp";
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new MediaInputError("Use PNG, JPEG, or WebP images.");
    return { bytes, mimeType, extension: mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp", id: typeof image.id === "string" ? image.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) : "" };
  });
}
