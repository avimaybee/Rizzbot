import { authenticatedFetch } from "./authHeaders";
import { getAuthHeaders } from "./authHeaders";

export interface TranscriptionResponse {
  transcript: string;
  cleanedTranscript?: string;
  durationMs?: number;
  language?: string;
  emotionalTone?: string;
  unclearSegments?: string[];
  // Practice mode fields
  draftText?: string;
  contextSummary?: string;
}

function extForMime(mime: string): string {
  const m = (mime || "").toLowerCase();
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  if (m.includes("ogg")) return "ogg";
  if (m.includes("mpeg") || m.includes("mp3")) return "mp3";
  if (m.includes("wav")) return "wav";
  if (m.includes("flac")) return "flac";
  return "webm";
}

export type TranscriptionMode = 'dictation' | 'therapist' | 'practice' | 'myvoice';

export const transcribeAudio = async (
  audioBlob: Blob,
  mode: TranscriptionMode,
  signal?: AbortSignal
): Promise<TranscriptionResponse> => {
  const formData = new FormData();
  const ext = extForMime(audioBlob.type);
  formData.append('audio', audioBlob, `recording.${ext}`);
  formData.append('mode', mode);

  const authHeaders = await getAuthHeaders();
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 45_000);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }
  try {
    const response = await authenticatedFetch('/api/voice/transcribe', {
      method: 'POST',
      headers: Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
      body: formData,
      signal: controller.signal,
    });

    const text = await response.text();
    if (!response.ok) {
      let msg = 'Transcription failed';
      try {
        const errorData = JSON.parse(text) as any;
        msg = errorData?.message || errorData?.error || msg;
      } catch { /* keep default */ }
      throw new Error(msg);
    }

    try {
      return JSON.parse(text) as TranscriptionResponse;
    } catch {
      return { transcript: text, cleanedTranscript: text } as TranscriptionResponse;
    }
  } catch (err) {
    // A caller abort (e.g. ChatComposer cancel) stays an AbortError so the UI can ignore it.
    if (signal?.aborted) throw err;
    const name = (err as any)?.name;
    if (timedOut || name === 'AbortError' || name === 'TimeoutError') {
      throw new Error('Transcription took too long. Try again.');
    }
    if (err instanceof TypeError || name === 'TypeError') {
      throw new Error('Connection dropped. Check your connection and try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
};
