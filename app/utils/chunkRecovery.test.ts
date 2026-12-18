import { describe, expect, test } from "bun:test";
import {
  canAutoRecoverFromChunkError,
  claimChunkRecovery,
  isChunkLoadError,
  type RecoveryStorage,
} from "./chunkRecovery";
import "../../tests/setup";

function memoryStorage(): RecoveryStorage & { clear: () => void } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    clear: () => map.clear(),
  };
}

describe("isChunkLoadError", () => {
  test("matches browser and Vite chunk load failures", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/A.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError({ name: "ChunkLoadError", message: "timeout" })).toBe(true);
  });

  test("ignores ordinary runtime errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError("network timeout")).toBe(false);
  });
});

describe("chunk recovery guard", () => {
  test("allows one reload, then blocks repeats inside the window and allows again after it", () => {
    const storage = memoryStorage();
    expect(canAutoRecoverFromChunkError({ online: true, now: 1_000, storage })).toBe(true);
    expect(claimChunkRecovery({ online: true, now: 1_000, storage })).toBe(true);
    expect(canAutoRecoverFromChunkError({ online: true, now: 5_000, storage })).toBe(false);
    expect(claimChunkRecovery({ online: true, now: 5_000, storage })).toBe(false);
    expect(canAutoRecoverFromChunkError({ online: true, now: 20_000, storage })).toBe(true);
    expect(claimChunkRecovery({ online: true, now: 20_000, storage })).toBe(true);
  });

  test("never auto-reloads while offline", () => {
    const storage = memoryStorage();
    expect(canAutoRecoverFromChunkError({ online: false, now: 1_000, storage })).toBe(false);
    expect(claimChunkRecovery({ online: false, now: 1_000, storage })).toBe(false);
  });

  test("fails closed when storage throws or is unavailable", () => {
    const broken: RecoveryStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(canAutoRecoverFromChunkError({ online: true, now: 1_000, storage: broken })).toBe(false);
    expect(claimChunkRecovery({ online: true, now: 1_000, storage: broken })).toBe(false);
    expect(claimChunkRecovery({ online: true, now: 1_000, storage: null })).toBe(false);
  });
});
