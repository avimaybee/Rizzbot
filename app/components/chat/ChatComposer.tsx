import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CornerDownRight, ImagePlus, Mic, Plus, Search, Send, Square, Trash2, X } from "lucide-react";
import { MAX_QUICK_SCREENSHOTS, optimizeImageFile } from "../../utils/imageOptimize";
import { getSupportedMimeType } from "../../hooks/useVoiceRecorder";
import { transcribeAudio } from "../../../services/voiceService";
import type { ReplyQuote } from "../../../services/chatApi";
import { haptics } from "../../utils/haptics";

export interface ComposerAttachment {
  id: string;
  preview: string;
  data: string;
  mimeType: string;
  width: number;
  height: number;
}

interface ChatComposerProps {
  draft: string;
  onDraftChange: (v: string) => void;
  attachments: ComposerAttachment[];
  onAttachmentsChange: (v: ComposerAttachment[]) => void;
  sending: boolean;
  preparing: boolean;
  onSend: () => void;
  onStop?: () => void;
  showSearchWeb?: boolean;
  searchWebDisabled?: boolean;
  onSearchWeb?: () => void;
  quoteReply?: ReplyQuote | null;
  onClearQuote?: () => void;
  refineLabel?: string | null;
  onClearRefine?: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  skippedNote: string | null;
  onSkippedNoteChange: (v: string | null) => void;
  droppedFiles?: File[] | null;
  onDroppedFilesHandled?: () => void;
}

const MAX_CHARS = 12_000;
const MAX_VOICE_SEC = 300;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|bmp|avif)$/i;

function decodedBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor(base64.length * 3 / 4) - padding;
}

function isLikelyImageFile(file: File): boolean {
  if (file.type && file.type.startsWith("image/")) return true;
  if (!file.type && IMAGE_EXT_RE.test(file.name)) return true;
  return IMAGE_EXT_RE.test(file.name);
}

function micStartErrorMessage(err: unknown): string {
  const name = err && typeof err === "object" ? (err as { name?: string }).name : undefined;
  if (name === "NotAllowedError" || name === "SecurityError") return "Mic blocked. Allow microphone in browser settings, then try again.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "No microphone found. Connect one and try again.";
  if (name === "NotReadableError" || name === "TrackStartError") return "Microphone is busy in another app. Close it and try again.";
  if (name === "NotSupportedError") return "Voice input is not supported in this browser.";
  return "Could not access microphone. Check permissions and try again.";
}

function formatVoiceTime(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

export function ChatComposer(props: ChatComposerProps) {
  const { draft, onDraftChange, attachments, onAttachmentsChange, sending, preparing, onSend } = props;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [textError, setTextError] = useState(false);
  const optimizingRef = useRef(false);
  const fileQueueRef = useRef<File[]>([]);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const startingRecordingRef = useRef(false);
  const mimeTypeRef = useRef<string>("audio/webm");
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const manualStopRef = useRef(false);
  const cancelledRef = useRef(false);
  const hadAudioEnergyRef = useRef(false);
  const analyserActiveRef = useRef(false);
  const autoStopTriggeredRef = useRef(false);
  const lightboxReturnRef = useRef<HTMLElement | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  // Refs prevent stale closures inside MediaRecorder/transcription callbacks
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const cursorPosRef = useRef<number | null>(null);

  // On Android Chrome, `accept="image/*"` often launches an OEM single-tap Gallery that blocks multi-select.
  // Omitting `accept` on Android routes through Android's multi-select Files/Photos chooser (`EXTRA_ALLOW_MULTIPLE`).
  const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);

  const canSend = (draft.trim().length > 0 || attachments.length > 0) && !sending && !preparing && !optimizing && !recording && !transcribing && !capturedBlob;
  const showCount = draft.length >= 10_500;
  const showVoiceBar = recording || transcribing || requestingMic || Boolean(capturedBlob);
  const nearVoiceLimit = recording && recordingTime >= MAX_VOICE_SEC - 20;
  const voiceRemainingLabel = formatVoiceTime(MAX_VOICE_SEC - Math.min(recordingTime, MAX_VOICE_SEC));

  const updateDraft = (value: string) => {
    const withinLimit = value.length <= MAX_CHARS;
    setTextError(!withinLimit);
    if (withinLimit) {
      draftRef.current = value;
      onDraftChange(value);
    }
  };

  const cleanupAudioHardware = () => {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    if (audioCtxRef.current) { audioCtxRef.current.close().catch(() => {}); audioCtxRef.current = null; }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setAudioLevel(0);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileQueueRef.current = [];
      cancelledRef.current = true;
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch { /* ignore */ }
      cleanupAudioHardware();
    };
  }, []);

  // Lightbox focus management: move focus in, trap Tab, and restore on close.
  const lightboxOpen = lightbox !== null;
  const attachmentsLengthRef = useRef(attachments.length);
  attachmentsLengthRef.current = attachments.length;
  useEffect(() => {
    if (!lightboxOpen) return;
    const overlay = lightboxRef.current;
    if (!overlay) return;
    const previous = lightboxReturnRef.current || (document.activeElement as HTMLElement | null);
    const getFocusable = () => Array.from(
      overlay.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    ).filter((el) => el.getClientRects().length > 0);
    const initial = getFocusable()[0] || overlay;
    initial.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightbox(null);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setLightbox((cur) => (cur !== null && cur < attachmentsLengthRef.current - 1 ? cur + 1 : cur));
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setLightbox((cur) => (cur !== null && cur > 0 ? cur - 1 : cur));
        return;
      }
      if (event.key === "Tab") {
        const items = getFocusable();
        if (!items.length) { event.preventDefault(); overlay.focus({ preventScroll: true }); return; }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !overlay.contains(active))) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && (active === last || !overlay.contains(active))) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const target = previous;
      if (target && typeof target.focus === "function") {
        window.requestAnimationFrame(() => { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } });
      }
    };
  }, [lightboxOpen]);

  useEffect(() => {
    const el = props.textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }
  }, [draft, props.textareaRef, showVoiceBar]);

  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  useEffect(() => {
    if (props.droppedFiles && props.droppedFiles.length > 0) {
      const files = props.droppedFiles;
      props.onDroppedFilesHandled?.();
      void addFiles(files);
    }
  }, [props.droppedFiles]);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    fileQueueRef.current.push(...files);
    if (optimizingRef.current) return;

    optimizingRef.current = true;
    setOptimizing(true);
    props.onSkippedNoteChange(null);
    const notes: string[] = [];
    let skippedCount = 0;
    let skippedBytes = 0;
    let skippedNonImage = 0;
    try {
      while (fileQueueRef.current.length > 0) {
        const file = fileQueueRef.current.shift()!;
        if (!isLikelyImageFile(file)) {
          skippedNonImage++;
          continue;
        }
        if (attachmentsRef.current.length >= MAX_QUICK_SCREENSHOTS) {
          skippedCount += 1 + fileQueueRef.current.length;
          fileQueueRef.current = [];
          break;
        }
        try {
          const image = await optimizeImageFile(file);
          if (!mountedRef.current) return;
          const total = attachmentsRef.current.reduce((bytes, item) => bytes + decodedBytes(item.data), 0);
          if (total + decodedBytes(image.data) > MAX_ATTACHMENT_BYTES) {
            skippedBytes++;
            continue;
          }
          const next = [...attachmentsRef.current, image];
          attachmentsRef.current = next;
          onAttachmentsChange(next);
        } catch {
          notes.push(`Couldn’t read “${file.name || "that image"}”. Try PNG, JPEG, or WebP.`);
        }
      }
    } finally {
      if (skippedCount) notes.push(`${skippedCount} skipped — up to ${MAX_QUICK_SCREENSHOTS} images at once.`);
      if (skippedBytes) notes.push(`${skippedBytes} skipped — total images capped at 8 MB.`);
      if (skippedNonImage) notes.push(`${skippedNonImage} non-image file${skippedNonImage > 1 ? "s" : ""} skipped.`);
      if (mountedRef.current) props.onSkippedNoteChange(notes.length ? notes.join(" ") : null);
      optimizingRef.current = false;
      setOptimizing(false);
    }
  };

  const runTranscribeBlob = async (blob: Blob) => {
    if (!blob || blob.size < 64) {
      setVoiceError("Didn’t catch any audio — try speaking a little closer.");
      return;
    }
    if (analyserActiveRef.current && !hadAudioEnergyRef.current) {
      setCapturedBlob(null);
      setVoiceError("No speech detected — check your mic or speak a bit closer.");
      return;
    }
    transcribeAbortRef.current?.abort();
    const controller = new AbortController();
    transcribeAbortRef.current = controller;
    setTranscribing(true);
    setVoiceError(null);
    try {
      const result = await transcribeAudio(blob, "dictation", controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      // Dictation stays verbatim: prefer the spoken transcript over any cleaned variant.
      const text = (result.transcript || result.cleanedTranscript || "").trim();
      if (!text) {
        setCapturedBlob(blob);
        setVoiceError("Didn’t catch any clear words in that clip. Tap Transcribe to try again.");
        return;
      }
      const currentDraft = draftRef.current;
      const el = props.textareaRef.current;
      const rawCursor = cursorPosRef.current ?? el?.selectionStart ?? currentDraft.length;
      const cursor = Math.min(Math.max(0, rawCursor), currentDraft.length);
      const before = currentDraft.slice(0, cursor);
      const after = currentDraft.slice(cursor);
      const sepBefore = before.length > 0 && !/[\s\n]$/.test(before) ? " " : "";
      const sepAfter = after.length > 0 && !/^[\s\n]/.test(after) ? " " : "";
      const next = before + sepBefore + text + sepAfter + after;
      if (next.length > MAX_CHARS) {
        setCapturedBlob(blob);
        setVoiceError("That transcript would push your message past 12,000 characters. Shorten your draft, then tap Transcribe to try again.");
        return;
      }
      const nextCursor = (before + sepBefore + text).length;
      setCapturedBlob(null);
      cursorPosRef.current = null;
      focusAfterVoiceRef.current = nextCursor;
      updateDraft(next);
      requestAnimationFrame(() => {
        const target = props.textareaRef.current;
        if (target) {
          focusAfterVoiceRef.current = null;
          target.focus();
          try { target.setSelectionRange(nextCursor, nextCursor); } catch { /* ignore */ }
        }
      });
    } catch (err: any) {
      if (controller.signal.aborted) return;
      setCapturedBlob(blob);
      setVoiceError(err?.message && err.message !== "Transcription failed" ? err.message : "Couldn’t transcribe that recording. Tap Transcribe to try again.");
    } finally {
      if (transcribeAbortRef.current === controller) {
        transcribeAbortRef.current = null;
        if (mountedRef.current) setTranscribing(false);
      }
    }
  };

  const startRecording = async () => {
    if (startingRecordingRef.current || recording || transcribing) return;
    startingRecordingRef.current = true;
    setRequestingMic(true);
    cursorPosRef.current = props.textareaRef.current?.selectionStart ?? draftRef.current.length;
    setVoiceError(null);
    setCapturedBlob(null);
    manualStopRef.current = false;
    cancelledRef.current = false;
    hadAudioEnergyRef.current = false;
    analyserActiveRef.current = false;
    autoStopTriggeredRef.current = false;
    haptics.light();
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        const unsupported = new Error("Voice input is not supported in this browser.");
        unsupported.name = "NotSupportedError";
        throw unsupported;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current || cancelledRef.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      const preferredMime = getSupportedMimeType();
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(stream, { mimeType: preferredMime });
        mimeTypeRef.current = preferredMime;
      } catch {
        rec = new MediaRecorder(stream);
        mimeTypeRef.current = rec.mimeType || "audio/webm";
      }
      mediaRecorderRef.current = rec;
      chunksRef.current = [];

      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      rec.onerror = () => {
        cancelledRef.current = true;
        manualStopRef.current = false;
        const fallbackBlob = chunksRef.current.length > 0
          ? new Blob(chunksRef.current, { type: mimeTypeRef.current || rec.mimeType || "audio/webm" })
          : null;
        chunksRef.current = [];
        if (fallbackBlob && fallbackBlob.size >= 64) {
          setCapturedBlob(fallbackBlob);
          setVoiceError("Recording failed — tap Transcribe to keep what was captured, or Discard to try again.");
        } else {
          setCapturedBlob(null);
          setVoiceError("Recording failed. Check your microphone and try again.");
        }
        setRecording(false);
        setRecordingTime(0);
        cleanupAudioHardware();
      };

      rec.onstop = () => {
        cleanupAudioHardware();
        setRecording(false);
        if (cancelledRef.current) {
          chunksRef.current = [];
          return;
        }
        const blob = new Blob(chunksRef.current, { type: mimeTypeRef.current || rec.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (manualStopRef.current) {
          void runTranscribeBlob(blob);
        } else if (blob.size >= 64) {
          setCapturedBlob(blob);
          setVoiceError("Recording stopped early — tap Transcribe to keep what was captured.");
        }
      };

      rec.start(1000);
      setRecording(true);
      setRecordingTime(0);
      timerRef.current = window.setInterval(() => {
        setRecordingTime((t) => {
          const next = t + 1;
          if (next >= MAX_VOICE_SEC && !autoStopTriggeredRef.current) {
            autoStopTriggeredRef.current = true;
            setTimeout(() => transcribeRecording(), 0);
          }
          return next;
        });
      }, 1000);

      try {
        const AC = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new AC();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        src.connect(analyser);
        audioCtxRef.current = ctx;
        analyserActiveRef.current = true;
        const bins = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(bins);
          let sum = 0;
          for (let i = 0; i < bins.length; i++) sum += bins[i];
          const avg = sum / bins.length;
          if (avg > 6) hadAudioEnergyRef.current = true;
          setAudioLevel(Math.min(1, avg / 96));
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch { /* visual level optional */ }
    } catch (err) {
      cleanupAudioHardware();
      if (!cancelledRef.current) setVoiceError(micStartErrorMessage(err));
    } finally {
      startingRecordingRef.current = false;
      if (mountedRef.current) setRequestingMic(false);
    }
  };

  const cancelRecording = () => {
    cancelledRef.current = true;
    manualStopRef.current = false;
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    setTranscribing(false);
    setRequestingMic(false);
    setCapturedBlob(null);
    setVoiceError(null);
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
    } catch { /* ignore */ }
    cleanupAudioHardware();
    setRecording(false);
    setRecordingTime(0);
  };

  const transcribeRecording = () => {
    if (capturedBlob && !recording) {
      void runTranscribeBlob(capturedBlob);
      return;
    }
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    manualStopRef.current = true;
    try {
      if (rec.state === "recording") {
        try { rec.requestData(); } catch { /* ignore */ }
        rec.stop();
      } else {
        const blob = new Blob(chunksRef.current, { type: mimeTypeRef.current || "audio/webm" });
        chunksRef.current = [];
        setRecording(false);
        cleanupAudioHardware();
        void runTranscribeBlob(blob);
      }
    } catch {
      const blob = new Blob(chunksRef.current, { type: mimeTypeRef.current || "audio/webm" });
      chunksRef.current = [];
      setRecording(false);
      cleanupAudioHardware();
      void runTranscribeBlob(blob);
    }
  };

  const removeAttachmentAt = (index: number) => {
    const target = attachments[index];
    if (!target) return;
    const next = attachments.filter((x) => x.id !== target.id);
    onAttachmentsChange(next);
    if (lightbox !== null) {
      if (next.length === 0) setLightbox(null);
      else if (lightbox >= next.length) setLightbox(next.length - 1);
    }
  };

  const openFilePicker = () => {
    if (attachments.length >= MAX_QUICK_SCREENSHOTS) {
      props.onSkippedNoteChange(`You already have ${MAX_QUICK_SCREENSHOTS} images attached. Remove one to add another.`);
      return;
    }
    fileRef.current?.click();
  };

  const focusAfterVoiceRef = useRef<number | null>(null);

  useEffect(() => {
    if (showVoiceBar) return;
    const pos = focusAfterVoiceRef.current;
    if (pos === null) return;
    focusAfterVoiceRef.current = null;
    const el = props.textareaRef.current;
    if (!el) return;
    el.focus();
    try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
  }, [showVoiceBar, props.textareaRef]);

  return (
    <div>
      <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <motion.div
            key="attachments-strip"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "hidden" }}
            className="mb-1.5"
          >
          <div className="flex items-center justify-between gap-2 px-0.5 mb-1.5">
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "rgba(26,18,8,0.55)" }}>
              {attachments.length} / {MAX_QUICK_SCREENSHOTS} image{attachments.length > 1 ? "s" : ""} attached
            </span>
            {attachments.length > 1 && (
              <button
                type="button"
                onClick={() => onAttachmentsChange([])}
                className="cursor-pointer shrink-0 inline-flex items-center rounded-full transition-colors hover:bg-[#EFE6DA]"
                style={{ height: 26, padding: "0 10px", border: "none", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "rgba(26,18,8,0.68)" }}
              >
                Clear all
              </button>
            )}
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1.5 pt-1.5" role="list" aria-label="Attached images">
            {attachments.map((a, i) => (
              <div key={a.id} role="listitem" className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => { lightboxReturnRef.current = document.activeElement as HTMLElement; setLightbox(i); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); lightboxReturnRef.current = document.activeElement as HTMLElement; setLightbox(i); } }}
                  aria-label={`Open image ${i + 1} of ${attachments.length}`}
                  className="cursor-pointer block"
                  style={{ background: "none", border: "none", padding: 0 }}
                >
                  <img src={a.preview} alt={`Attached image ${i + 1}`} style={{ width: 60, height: 60, borderRadius: 12, objectFit: "cover", border: "1px solid #E8E0D4" }} />
                </button>
                <span aria-hidden="true" style={{ position: "absolute", left: 4, bottom: 4, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", fontSize: 10, fontWeight: 600, borderRadius: 6, padding: "1px 5px", fontFamily: "'DM Sans', sans-serif" }}>{i + 1}</span>
                <button
                  type="button"
                  onClick={() => removeAttachmentAt(i)}
                  aria-label={`Remove image ${i + 1} of ${attachments.length}`}
                  className="cursor-pointer group"
                  style={{ position: "absolute", top: -6, right: -6, width: 44, height: 44, background: "transparent", border: "none", padding: 0, display: "flex", alignItems: "flex-start", justifyContent: "flex-end" }}
                >
                  <span
                    aria-hidden="true"
                    className="transition-transform group-hover:scale-105 group-active:scale-95"
                    style={{ width: 22, height: 22, borderRadius: "50%", backgroundColor: "#1A1208", border: "2px solid #F5EFE6", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 1px 4px rgba(0,0,0,0.2)" }}
                  >
                    <X size={11} strokeWidth={2.5} />
                  </span>
                </button>
              </div>
            ))}
            {attachments.length < MAX_QUICK_SCREENSHOTS && (
              <button
                type="button"
                onClick={openFilePicker}
                aria-label="Add more images"
                title="Add more images"
                className="cursor-pointer shrink-0 flex flex-col items-center justify-center gap-0.5 transition-colors hover:bg-[#F5E8E0]/60"
                style={{ width: 60, height: 60, borderRadius: 12, border: "1.5px dashed #D6CBBF", backgroundColor: "#FDFAF5", color: "rgba(26,18,8,0.55)" }}
              >
                <Plus size={18} strokeWidth={2} />
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, fontWeight: 600 }}>Add</span>
              </button>
            )}
          </div>
        </motion.div>
        )}
      </AnimatePresence>
      {props.skippedNote && (
        <div role="status" className="flex items-center justify-between gap-2 mb-1.5 px-1">
          <p style={{ flex: 1, minWidth: 0, fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "#A8401C", margin: 0, overflowWrap: "anywhere" }}>{props.skippedNote}</p>
          <button
            type="button"
            onClick={() => props.onSkippedNoteChange(null)}
            className="cursor-pointer shrink-0 inline-flex items-center rounded-full transition-colors hover:bg-[#EFE6DA]"
            style={{ height: 26, padding: "0 10px", border: "none", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "rgba(26,18,8,0.68)" }}
          >
            Dismiss
          </button>
        </div>
      )}
      <div
        onClick={(e) => {
          const target = e.target instanceof Element ? e.target : null;
          if (target?.closest("button, input, textarea, select, a, label, [role='button'], [contenteditable='true']")) return;
          props.textareaRef.current?.focus();
        }}
        className="transition-colors duration-150 border border-[#E4D9CB] focus-within:border-[#C8522A]/45"
        style={{ backgroundColor: "#FDFAF5", borderRadius: 20, padding: "6px 8px" }}
      >
        <AnimatePresence initial={false}>
          {props.refineLabel && (
            <motion.div
              key="refine-strip"
              initial={{ opacity: 0, height: 0, marginBottom: 0 }}
              animate={{ opacity: 1, height: "auto", marginBottom: 6 }}
              exit={{ opacity: 0, height: 0, marginBottom: 0 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              style={{ overflow: "hidden" }}
            >
              <div
                className="flex items-center gap-2 pl-2.5 pr-0 rounded-xl"
                style={{
                  backgroundColor: "#F5EFE6",
                  borderLeft: "2.5px solid #C8522A",
                }}
              >
                <CornerDownRight size={13} strokeWidth={2.2} color="#C8522A" className="shrink-0" />
                <span className="truncate flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#1A1208" }}>
                  {props.refineLabel}
                </span>
                {props.onClearRefine && (
                  <button
                    type="button"
                    onClick={props.onClearRefine}
                    aria-label="Clear refinement reference"
                    className="cursor-pointer shrink-0 rounded-full hover:bg-black/5 flex items-center justify-center"
                    style={{ background: "none", border: "none", color: "rgba(26,18,8,0.45)", width: 44, height: 44, padding: 0 }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </motion.div>
          )}
          {props.quoteReply && (
            <motion.div
              key="quote-strip"
              initial={{ opacity: 0, height: 0, marginBottom: 0 }}
              animate={{ opacity: 1, height: "auto", marginBottom: 6 }}
              exit={{ opacity: 0, height: 0, marginBottom: 0 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              style={{ overflow: "hidden" }}
            >
              <div
                className="flex items-center gap-2 pl-2.5 pr-0 rounded-xl"
                style={{
                  backgroundColor: "#F5EFE6",
                  borderLeft: "2.5px solid #C8522A",
                }}
              >
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, color: "#9E3B1A", margin: 0, lineHeight: 1.25 }}
                  >
                    {props.quoteReply.author}
                  </p>
                  <p
                    className="truncate"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.66)", margin: 0, lineHeight: 1.3 }}
                  >
                    {props.quoteReply.text}
                  </p>
                </div>
                {props.onClearQuote && (
                  <button
                    type="button"
                    onClick={props.onClearQuote}
                    aria-label="Clear quoted reply"
                    className="cursor-pointer shrink-0 rounded-full hover:bg-black/5 flex items-center justify-center"
                    style={{ background: "none", border: "none", color: "rgba(26,18,8,0.45)", width: 44, height: 44, padding: 0 }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {showVoiceBar ? (
          <motion.div
              key="voice-bar"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
              className="@container flex items-center gap-2 @max-[300px]:gap-1.5 px-1"
            >
            <span className="sr-only" role="status" aria-live="polite">
              {transcribing ? "Transcribing audio" : requestingMic ? "Starting microphone" : recording ? "Recording audio" : "Audio clip ready"}
            </span>
            {transcribing ? (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <span className="w-4 h-4 rounded-full animate-spin shrink-0" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                <span className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.65)" }}>
                  Transcribing audio…
                </span>
              </div>
            ) : requestingMic ? (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <span className="w-4 h-4 rounded-full animate-spin shrink-0" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                <span className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.65)" }}>
                  Starting microphone…
                </span>
              </div>
            ) : recording ? (
              <div className="flex items-center gap-2 @max-[300px]:gap-1.5 flex-1 min-w-0">
                <span className={nearVoiceLimit ? "relative hidden @[300px]:flex h-2.5 w-2.5 shrink-0" : "relative flex h-2.5 w-2.5 shrink-0"}>
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#C8522A] opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#C8522A]" />
                </span>
                <span className="shrink-0 tabular-nums" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, fontWeight: 600, color: nearVoiceLimit ? "#C8522A" : "#1A1208" }}>
                  {formatVoiceTime(recordingTime)}
                </span>
                {nearVoiceLimit && (
                  <span className="shrink-0 whitespace-nowrap" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, color: "#C8522A" }}>
                    {voiceRemainingLabel} left
                  </span>
                )}
                <div className={`${nearVoiceLimit ? "hidden @[325px]:flex" : "hidden @[290px]:flex"} items-center gap-0.5 h-5 shrink-0`} aria-hidden="true">
                  {[0.45, 0.8, 1, 0.7, 0.5].map((m, idx) => (
                    <span
                      key={idx}
                      style={{
                        width: 3,
                        height: `${Math.max(4, Math.round(4 + audioLevel * 16 * m))}px`,
                        borderRadius: 99,
                        backgroundColor: "#C8522A",
                        opacity: 0.45 + audioLevel * 0.55,
                        transition: "height 80ms ease-out",
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <>
                <span className="hidden flex-1 truncate @max-[300px]:inline" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.7)" }}>
                  Clip ready
                </span>
                <span className="flex-1 truncate @max-[300px]:hidden" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.7)" }}>
                  Audio clip ready
                </span>
              </>
            )}
            <button type="button" onClick={cancelRecording} className="cursor-pointer shrink-0 transition-colors hover:bg-[#F5EFE6] px-3 @max-[300px]:px-2.5" style={{ height: 44, borderRadius: 12, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "rgba(26,18,8,0.65)" }}>
              {transcribing || requestingMic ? "Cancel" : "Discard"}
            </button>
            {!transcribing && !requestingMic && (
              <button type="button" onClick={transcribeRecording} className="cursor-pointer shrink-0 flex items-center gap-1.5 px-3 @max-[300px]:px-2.5 transition-transform active:scale-95" style={{ height: 44, borderRadius: 12, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600 }}>
                {recording && <Square size={11} fill="#fff" className="hidden @[300px]:block" />}
                Transcribe
              </button>
            )}
            </motion.div>
        ) : (
          <motion.div
            key="action-bar"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.14 }}
          >
            <label htmlFor="chat-composer-input" className="sr-only">Message Kai</label>
            <div className="flex items-end gap-1">
              <input
                ref={fileRef}
                type="file"
                accept={isAndroid ? undefined : "image/*"}
                multiple
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => {
                  const picked = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = "";
                  void addFiles(picked);
                }}
              />
              <button
                type="button"
                onClick={openFilePicker}
                aria-label="Attach up to 10 images"
                title="Attach images (up to 10)"
                className="cursor-pointer shrink-0 flex items-center justify-center rounded-xl transition-colors hover:bg-[#F5E8E0]/60"
                style={{ width: 44, height: 44, border: "none", background: "none", color: attachments.length > 0 ? "#C8522A" : "rgba(26,18,8,0.62)" }}
              >
                <ImagePlus size={19} />
              </button>
              <button
                type="button"
                onClick={() => void startRecording()}
                aria-label="Record voice"
                title="Voice note"
                className="cursor-pointer shrink-0 flex items-center justify-center rounded-xl transition-colors hover:bg-[#F5E8E0]/60"
                style={{ width: 44, height: 44, border: "none", background: "none", color: "rgba(26,18,8,0.62)" }}
              >
                <Mic size={19} />
              </button>
              {props.showSearchWeb && (
                <button
                  type="button"
                  onClick={props.onSearchWeb}
                  disabled={props.searchWebDisabled || !props.onSearchWeb}
                  aria-label="Search the web"
                  title={props.searchWebDisabled ? "Add text only to search the web" : "Search the web (public lookup)"}
                  className={`${props.searchWebDisabled ? "cursor-default" : "cursor-pointer hover:bg-[#F5E8E0]/60"} shrink-0 flex items-center justify-center rounded-xl transition-colors`}
                  style={{ width: 44, height: 44, border: "none", background: "none", color: props.searchWebDisabled ? "rgba(26,18,8,0.28)" : "rgba(26,18,8,0.62)" }}
                >
                  <Search size={18} />
                </button>
              )}
              <textarea
                id="chat-composer-input"
                ref={props.textareaRef}
                value={draft}
                onChange={(e) => updateDraft(e.target.value)}
                onPaste={(e) => {
                  const pastedFiles: File[] = [];
                  const seen = new Set<string>();
                  const pushUnique = (f: File | null) => {
                    if (!f || !isLikelyImageFile(f)) return;
                    const sig = `${f.name}:${f.size}:${f.type}`;
                    if (seen.has(sig)) return;
                    seen.add(sig);
                    pastedFiles.push(f);
                  };
                  if (e.clipboardData?.files?.length) {
                    for (let i = 0; i < e.clipboardData.files.length; i++) pushUnique(e.clipboardData.files[i]);
                  }
                  const items = e.clipboardData?.items;
                  if (items) {
                    for (let i = 0; i < items.length; i++) {
                      if (items[i].type.startsWith("image/")) pushUnique(items[i].getAsFile());
                    }
                  }
                  if (pastedFiles.length) {
                    e.preventDefault();
                    const text = e.clipboardData?.getData("text/plain");
                    if (text) {
                      const { selectionStart, selectionEnd } = e.currentTarget;
                      updateDraft(draft.slice(0, selectionStart) + text + draft.slice(selectionEnd));
                    }
                    void addFiles(pastedFiles);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const isDesktop = window.matchMedia("(pointer: fine)").matches;
                  if (e.key === "Enter" && !e.shiftKey && isDesktop) {
                    e.preventDefault();
                    if (canSend) onSend();
                  }
                }}
                placeholder={attachments.length > 0 ? "Add context or ask what to reply…" : "Message Kai…"}
                rows={1}
                className="border-0 outline-none ring-0 focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0 placeholder:text-[#7D6F61]"
                style={{ flex: 1, minWidth: 0, resize: "none", overflowY: "auto", background: "transparent", border: "none", outline: "none", boxShadow: "none", padding: "10px 6px", fontFamily: "'DM Sans', sans-serif", fontSize: 16, color: "#1A1208", minHeight: 44, maxHeight: 160, lineHeight: "24px" }}
              />
              {sending && props.onStop ? (
                <button
                  type="button"
                  onClick={() => { haptics.light(); props.onStop?.(); }}
                  aria-label="Stop generating"
                  title="Stop generating"
                  className="cursor-pointer shrink-0 flex items-center justify-center transition-all active:scale-95 hover:opacity-90"
                  style={{ width: 44, height: 44, borderRadius: 22, border: "none", backgroundColor: "#1A1208", color: "#fff" }}
                >
                  <Square size={14} fill="#fff" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onSend}
                  disabled={!canSend}
                  aria-label="Send message"
                  title="Send"
                  className={`${canSend ? "cursor-pointer hover:opacity-95 active:scale-95" : "cursor-default"} shrink-0 flex items-center justify-center transition-all`}
                  style={{ width: 44, height: 44, borderRadius: 22, border: "none", backgroundColor: canSend ? "#A8401C" : "#E8E0D4", color: "#fff", opacity: canSend ? 1 : 0.6 }}
                >
                  <Send size={17} />
                </button>
              )}
            </div>
            {showCount && (
              <div style={{ textAlign: "right", padding: "2px 4px 0" }}>
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: draft.length >= 11_800 ? "#A8401C" : "rgba(26,18,8,0.45)" }}>{draft.length.toLocaleString()} / 12,000</span>
              </div>
            )}
          </motion.div>
        )}
        {optimizing && (
          <div role="status" className="flex items-center gap-2 px-1.5 pt-1.5">
            <span className="w-3.5 h-3.5 rounded-full animate-spin shrink-0" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
            <span className="min-w-0" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.62)" }}>Optimizing images…</span>
          </div>
        )}
        {textError && (
          <p role="alert" className="px-1.5 pt-1.5" style={{ margin: 0, fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 500, lineHeight: 1.4, color: "#A8401C" }}>
            Keep your message to 12,000 characters.
          </p>
        )}
        {voiceError && (
          <div role="alert" className="flex items-center justify-between gap-2 px-1.5 pt-1.5">
            <span className="min-w-0 flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "#A8401C", fontWeight: 500, overflowWrap: "anywhere" }}>{voiceError}</span>
            <button
              type="button"
              onClick={() => setVoiceError(null)}
              className="cursor-pointer shrink-0 inline-flex items-center rounded-full transition-colors hover:bg-[#EFE6DA]"
              style={{ height: 28, padding: "0 11px", border: "none", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.68)", fontWeight: 600 }}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>
      <AnimatePresence>
        {lightbox !== null && attachments[lightbox] && (
          <motion.div
            key="composer-lightbox"
            ref={lightboxRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`Image ${lightbox + 1} of ${attachments.length}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, backgroundColor: "rgba(26,18,8,0.7)", zIndex: 90, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
            onClick={() => setLightbox(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: "90vw", maxHeight: "85vh", backgroundColor: "#FDFAF5", borderRadius: 16, padding: 12 }}
            >
              <img src={attachments[lightbox].preview} alt={`Attached image ${lightbox + 1}`} style={{ maxWidth: "100%", maxHeight: "65vh", objectFit: "contain", borderRadius: 12 }} />
              <div className="flex items-center justify-between mt-2">
                <button type="button" disabled={lightbox === 0} onClick={() => setLightbox(lightbox - 1)} aria-label="Previous image" className="cursor-pointer" style={{ width: 44, height: 44, borderRadius: 12, border: "1px solid #E8E0D4", background: lightbox === 0 ? "#F5EFE6" : "#fff", opacity: lightbox === 0 ? 0.4 : 1 }}>‹</button>
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.6)" }}>Image {lightbox + 1} of {attachments.length}</span>
                <button type="button" disabled={lightbox === attachments.length - 1} onClick={() => setLightbox(lightbox + 1)} aria-label="Next image" className="cursor-pointer" style={{ width: 44, height: 44, borderRadius: 12, border: "1px solid #E8E0D4", background: lightbox === attachments.length - 1 ? "#F5EFE6" : "#fff", opacity: lightbox === attachments.length - 1 ? 0.4 : 1 }}>›</button>
              </div>
              <div className="flex gap-2 mt-2">
                <button
                  type="button"
                  onClick={() => removeAttachmentAt(lightbox)}
                  aria-label={`Remove image ${lightbox + 1}`}
                  className="cursor-pointer flex items-center justify-center gap-1.5"
                  style={{ height: 44, padding: "0 14px", borderRadius: 12, border: "1px solid #E8E0D4", backgroundColor: "#FDF0F0", color: "#A8401C", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600 }}
                >
                  <Trash2 size={15} /> Remove
                </button>
                <button type="button" onClick={() => setLightbox(null)} className="cursor-pointer flex-1" style={{ height: 44, borderRadius: 12, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Close</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
