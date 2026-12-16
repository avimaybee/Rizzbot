import { useEffect, useMemo, useRef, useState } from "react";
import { useSessionState } from "../utils/useSessionState";
import { useNavigate } from "react-router";
import { motion, useReducedMotion } from "motion/react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Mic,
  Pencil,
  Square,
  Tag,
  X,
} from "lucide-react";
import { TabBar } from "./TabBar";
import { GrainOverlay } from "./GrainOverlay";
import { Skeleton } from "./ui/Skeleton";
import { useToast } from "./ui/Toast";
import { haptics } from "../utils/haptics";
import { useAppContext } from "../app-context";
import {
  buildQuickPromptFromRequest,
  getQuickAdvice,
  QUICK_PROMPT_LIMIT,
} from "../../services/quickAdviceService";
import { useVoiceRecorder } from "../hooks/useVoiceRecorder";
import { transcribeAudio } from "../../services/voiceService";
import { createSession, flushPendingSessions, queuePendingSession, submitFeedback } from "../../services/dbService";
import { logSession, saveFeedback } from "../../services/feedbackService";
import { QuickAdviceRequest, QuickAdviceResponse } from "../../types";
import { isQuickAdviceDegraded } from "../../services/quickAdvice";
import { useScrollFade } from "../utils/useScrollFade";
import { shuffledLoadingLines, loadingLineForElapsed } from "../utils/loadingLines";
import { MAX_QUICK_SCREENSHOTS, optimizeImageFile, clampScreenshotList } from "../utils/imageOptimize";
import { uploadQuickImagesToR2 } from "../../services/mediaService";
import { triggerPassiveVoiceLearning } from "../../services/voiceLearningService";
import { ReplyHeroCard } from "./quick/ReplyHeroCard";
import { FriendSummaryCard } from "./quick/FriendSummaryCard";
import { PickedTray } from "./quick/PickedTray";
import { ToneRail } from "./quick/ToneRail";

const toneOptions = [
  { key: "Real", help: null },
  { key: "Smooth", help: null },
  { key: "Playful", help: null },
  { key: "Bold", help: null },
  { key: "Your Style", help: "Uses your saved voice profile when available." },
] as const;

type Tone = (typeof toneOptions)[number]["key"];

const toneMap: Record<Tone, keyof QuickAdviceResponse["suggestions"]> = {
  Real: "real",
  Smooth: "smooth",
  Playful: "playful",
  Bold: "bold",
  "Your Style": "yourStyle",
};

const feedbackTypeMap: Record<Tone, string> = {
  Real: "real",
  Smooth: "smooth",
  Playful: "playful",
  Bold: "bold",
  "Your Style": "yourStyle",
};

// Rotating loading lines live in app/utils/loadingLines.ts (organic wingman
// voice, no fake precision). Shuffled per run so repeats never read the same.

function shuffledLines(): string[] {
  return shuffledLoadingLines();
}

const contextOptions = [
  { value: "stranger", label: "STRANGER" },
  { value: "new", label: "NEW" },
  { value: "talking", label: "TALKING" },
  { value: "dating", label: "DATING" },
  { value: "complicated", label: "COMPLEX" },
  { value: "friends", label: "FRIENDS" },
  { value: "ex", label: "EX" },
] as const;

type ContextOption = (typeof contextOptions)[number]["value"];

const toOptimizedPreview = async (file: File): Promise<string> => {
  const optimized = await optimizeImageFile(file);
  return optimized.preview;
};

const MAX_TEXTAREA_HEIGHT = 220;
const PLACEHOLDER_SUMMARY = "Keep it light, match their energy, and leave an easy lane to reply.";

function resizeQuickTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  const next = Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT);
  el.style.height = `${next}px`;
  el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
}

function insertTranscriptAt(current: string, transcript: string, rawCursor: number | null) {
  const cursor = Math.min(Math.max(0, rawCursor ?? current.length), current.length);
  const before = current.slice(0, cursor);
  const after = current.slice(cursor);
  const sepBefore = before.length > 0 && !/[\s\n]$/.test(before) ? " " : "";
  const sepAfter = after.length > 0 && !/^[\s\n]/.test(after) ? " " : "";
  return {
    next: before + sepBefore + transcript + sepAfter + after,
    cursor: (before + sepBefore + transcript).length,
  };
}

type QuickSaveState =
  | { status: "saving" }
  | { status: "saved"; note?: string }
  | { status: "queued"; note?: string }
  | { status: "failed"; note: string };

export function QuickModeScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { authUser, userProfile, userId, appSettings, applyLearnedProfile, runWellbeingCheck } = useAppContext();

  const [showResults, setShowResults] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [theirMessage, setTheirMessage] = useSessionState("quick_theirMessage", "", authUser?.uid);
  const [goal, setGoal] = useSessionState("quick_goal", "", authUser?.uid);
  const [yourDraft, setYourDraft] = useSessionState("quick_yourDraft", "", authUser?.uid);
  const [context, setContext] = useSessionState<ContextOption>("quick_context", "new", authUser?.uid);
  const [activeTone, setActiveTone] = useSessionState<Tone>("quick_tone", "Real", authUser?.uid);
  const [showStyleTooltip, setShowStyleTooltip] = useState<string | null>(null);
  const [waitDismissed, setWaitDismissed] = useState(false);
  const prefersReducedMotion = useReducedMotion();
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [result, setResult] = useState<QuickAdviceResponse | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<QuickSaveState | null>(null);
  const [processingImages, setProcessingImages] = useState(false);
  const [feedbackVotes, setFeedbackVotes] = useState<Record<string, "helpful" | "off">>({});
  const [picked, setPicked] = useState<Record<string, { tone: string; variation: number; text: string }>>({});
  const [pickedCopied, setPickedCopied] = useState(false);
  const [cursor, setCursor] = useState<Record<Tone, number>>({
    Real: 0,
    Smooth: 0,
    Playful: 0,
    Bold: 0,
    "Your Style": 0,
  });
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const pickedCopyTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const goalRef = useRef<HTMLTextAreaElement | null>(null);
  const lastFocusedFieldRef = useRef<"theirMessage" | "goal" | "yourDraft">("theirMessage");
  const mountedRef = useRef(true);
  const imageJobsRef = useRef(0);
  const analysisAbortRef = useRef<AbortController | null>(null);
  const resultsTopRef = useRef<HTMLDivElement | null>(null);
  const [loadingElapsed, setLoadingElapsed] = useState(0);
  const [showDraftInput, setShowDraftInput] = useState(false);
  const [loadingLines, setLoadingLines] = useState<string[]>(() => shuffledLoadingLines());
  const [modelStatus, setModelStatus] = useState<{ model: string; effort: string; attempt: number } | null>(null);
  const [confirmAction, setConfirmAction] = useState<null | "edit" | "redo">(null);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [dictationTarget, setDictationTarget] = useState<"theirMessage" | "goal" | "yourDraft" | null>(null);
  const [dictationTranscribing, setDictationTranscribing] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const dictationAbortRef = useRef<AbortController | null>(null);
  const dictationCursorRef = useRef<number | null>(null);
  const dictationTargetRef = useRef<"theirMessage" | "goal" | "yourDraft" | null>(null);
  const dictationStartingRef = useRef(false);
  const lastAttemptRef = useRef(0);
  const theirMessageTextRef = useRef(theirMessage);
  theirMessageTextRef.current = theirMessage;
  const goalTextRef = useRef(goal);
  goalTextRef.current = goal;
  const yourDraftTextRef = useRef(yourDraft);
  yourDraftTextRef.current = yourDraft;
  const {
    isRecording: dictationRecording,
    recordingTime: dictationSeconds,
    error: recorderError,
    startRecording: startDictationRecording,
    stopRecording: stopDictationRecording,
    clearRecording: clearDictationRecording,
  } = useVoiceRecorder();

  // Restore the last analysis after a refresh so results aren't lost.
  // Screenshots themselves aren't restored (too big for sessionStorage) —
  // input text/stage/tone already persist via useSessionState.
  useEffect(() => {
    const uid = authUser?.uid;
    if (!uid || result || isLoading || showResults) return;
    try {
      const raw = sessionStorage.getItem(`quick_last_result_${uid}`);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { v?: number; savedAt?: number; result?: QuickAdviceResponse };
      if (typeof parsed.savedAt === "number" && Date.now() - parsed.savedAt > 48 * 3600 * 1000) {
        sessionStorage.removeItem(`quick_last_result_${uid}`);
        return;
      }
      const saved = parsed?.result;
      if (saved && typeof saved === "object" && (saved as any).suggestions && typeof (saved as any).suggestions === "object") {
        setResult(saved as QuickAdviceResponse);
        setShowResults(true);
      }
    } catch {
      // Corrupt cache — start fresh
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser?.uid]);

  // Scroll to the top of results when a new analysis lands (keep header controls visible)
  useEffect(() => {
    if (showResults) {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [showResults, result]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      analysisAbortRef.current?.abort();
      dictationAbortRef.current?.abort();
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (pickedCopyTimerRef.current) window.clearTimeout(pickedCopyTimerRef.current);
    };
  }, []);

  // Keep the sticky Analyze CTA above the iOS keyboard when visualViewport shrinks.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboardInset(inset > 80 ? Math.round(inset) : 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    if (recorderError) haptics.error();
  }, [recorderError]);

  useEffect(() => {
    runWellbeingCheck(); if (!(activeTone in toneMap)) setActiveTone("Real"); try { sessionStorage.removeItem("quick_screenshots"); if (authUser?.uid) sessionStorage.removeItem(`quick_screenshots_${authUser.uid}`); } catch {}
  }, [runWellbeingCheck]);

  const selectedOptions = useMemo(() => {
    if (!result) return [];
    const key = toneMap[activeTone];
    const options = result.suggestions[key];
    return Array.isArray(options) ? options : [];
  }, [activeTone, result]);

  const selectedOption = selectedOptions.length
    ? selectedOptions[cursor[activeTone] % selectedOptions.length]
    : null;

  const isDegraded = useMemo(() => (result ? isQuickAdviceDegraded(result) : false), [result]);

  const toneHasOptions = (key: Tone) => (result?.suggestions[toneMap[key]]?.length ?? 0) > 0;

  const promptChars = useMemo(
    () =>
      buildQuickPromptFromRequest({
        theirMessage: theirMessage.trim() || (screenshots.length > 0 ? "Analyze the conversation screenshot" : ""),
        goal: screenshots.length > 0 ? goal.trim() : undefined,
        yourDraft: yourDraft.trim() || undefined,
        context,
        screenshots: screenshots.length > 0 ? screenshots : undefined,
        userStyle: userProfile || undefined,
        userId: authUser?.uid,
      }).length,
    [theirMessage, goal, yourDraft, context, screenshots, userProfile, authUser?.uid]
  );
  const promptTooLong = promptChars > QUICK_PROMPT_LIMIT;
  const showPromptCount = promptChars >= QUICK_PROMPT_LIMIT - 2000;
  const canAnalyze =
    (theirMessage.trim().length > 0 || screenshots.length > 0) &&
    !promptTooLong &&
    !dictationRecording &&
    !dictationTranscribing;

  const readSummary = useMemo(() => {
    if (!result) return "";
    const candidates = [result.summary, result.tacticalSummary, isDegraded ? "" : result.proTip];
    for (const candidate of candidates) {
      const value = typeof candidate === "string" ? candidate.trim() : "";
      if (value && value !== PLACEHOLDER_SUMMARY) return value;
    }
    return "";
  }, [result, isDegraded]);

  const waitMessage = result?.suggestions?.wait?.trim() || "";
  const showWaitBanner = Boolean(result && (waitMessage || result.shouldWait) && !waitDismissed);

  const clearPickedCopyTimer = () => {
    if (pickedCopyTimerRef.current !== null) {
      window.clearTimeout(pickedCopyTimerRef.current);
      pickedCopyTimerRef.current = null;
    }
  };

  const updatePickedCopied = (copied: boolean) => {
    clearPickedCopyTimer();
    setPickedCopied(copied);
    if (copied) {
      pickedCopyTimerRef.current = window.setTimeout(() => {
        pickedCopyTimerRef.current = null;
        if (mountedRef.current) setPickedCopied(false);
      }, 1500);
    }
  };

  const attachImages = async (files: File[], verb: "attached" | "pasted") => {
    if (files.length === 0) return;
    const remainingSlots = MAX_QUICK_SCREENSHOTS - screenshots.length;
    if (remainingSlots <= 0) {
      toast("Maximum 10 screenshots — remove one to add another", "error");
      return;
    }
    const kept = files.slice(0, remainingSlots);
    const overflow = files.length - kept.length;
    imageJobsRef.current += 1;
    setProcessingImages(true);
    try {
      const results = await Promise.allSettled(kept.map((f) => toOptimizedPreview(f)));
      const encoded: string[] = [];
      let failed = 0;
      for (const result of results) {
        if (result.status === "fulfilled") encoded.push(result.value);
        else failed += 1;
      }
      if (encoded.length > 0) {
        setScreenshots((prev) => clampScreenshotList(prev, encoded, MAX_QUICK_SCREENSHOTS));
      }
      if (encoded.length === 0) {
        toast("Couldn’t read that image — try PNG or JPG.", "error");
      } else if (failed > 0 || overflow > 0) {
        const bits = [`${encoded.length} ${verb}`];
        if (failed > 0) bits.push(`${failed} couldn’t be read — try PNG or JPG`);
        if (overflow > 0) bits.push(`${overflow} extra skipped (max 10)`);
        toast(bits.join(" · "), "error");
      } else {
        toast(`${encoded.length} screenshot${encoded.length === 1 ? "" : "s"} ${verb}`, "success");
      }
    } finally {
      imageJobsRef.current = Math.max(0, imageJobsRef.current - 1);
      if (mountedRef.current && imageJobsRef.current === 0) setProcessingImages(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      await attachImages(Array.from(files), "attached");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const insertPastedText = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const append = (prev: string) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${clean}` : clean);
    const target =
      lastFocusedFieldRef.current === "yourDraft" && (showDraftInput || yourDraft.trim())
        ? "yourDraft"
        : lastFocusedFieldRef.current === "goal" && screenshots.length > 0
        ? "goal"
        : "theirMessage";
    if (target === "yourDraft") setYourDraft(append);
    else if (target === "goal") setGoal(append);
    else setTheirMessage(append);
  };

  const handlePaste = async (e: React.ClipboardEvent | ClipboardEvent) => {
    const clipboardData = e.clipboardData;
    const items = clipboardData?.items;
    if (!clipboardData || !items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length === 0) return;
    const plainText = clipboardData.getData("text/plain") || "";
    const target = e.target;
    const editableTarget =
      target instanceof HTMLElement &&
      (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable);
    if (plainText.trim()) {
      if (editableTarget) {
        // Let the browser insert the accompanying text into the focused field.
      } else {
        e.preventDefault();
        insertPastedText(plainText);
      }
    } else {
      e.preventDefault();
    }
    await attachImages(imageFiles, "pasted");
  };

  useEffect(() => {
    if (showResults || isLoading) return;
    const onPaste = (e: ClipboardEvent) => {
      void handlePaste(e);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showResults, isLoading, screenshots.length, theirMessage, goal, yourDraft, showDraftInput]);

  const handleAnalyze = async () => {
    if (isLoading || analysisAbortRef.current) return;
    if (!theirMessage.trim() && screenshots.length === 0) {
      toast("Add a message or screenshot first", "error");
      return;
    }
    if (promptTooLong) {
      toast("That’s a bit too long — shorten the message or draft.", "error");
      return;
    }

    const controller = new AbortController();
    analysisAbortRef.current = controller;
    setIsLoading(true);
    setShowResults(false);
    setResult(null);
    setAnalysisError(null);
    setSaveState(authUser?.uid ? { status: "saving" } : null);
    try {
      if (authUser?.uid) sessionStorage.removeItem(`quick_last_result_${authUser.uid}`);
    } catch {
      // Cache cleanup is best-effort.
    }
    setFeedbackVotes({});
    setPicked({});
    updatePickedCopied(false);
    setWaitDismissed(false);
    setCursor({ Real: 0, Smooth: 0, Playful: 0, Bold: 0, "Your Style": 0 });
    setLoadingElapsed(0);
    setLoadingLines(shuffledLines());
    setModelStatus(null);
    lastAttemptRef.current = 0;
    haptics.medium();

    const loadingTimer = setInterval(() => {
      if (mountedRef.current) setLoadingElapsed((prev) => prev + 1);
    }, 1000);

    try {
      const quickRequest: QuickAdviceRequest = {
        signal: controller.signal,
        theirMessage: theirMessage.trim() || (screenshots.length > 0 ? "Analyze the conversation screenshot" : ""),
        goal: screenshots.length > 0 ? goal.trim() || undefined : undefined,
        yourDraft: yourDraft.trim() || undefined,
        context,
        screenshots: screenshots.length ? screenshots : undefined,
        userStyle: userProfile || undefined,
        userId: authUser?.uid,
      };
      const response = await getQuickAdvice(quickRequest, (s) => {
        if (!mountedRef.current) return;
        if (s.attempt !== lastAttemptRef.current) {
          lastAttemptRef.current = s.attempt;
          setLoadingElapsed(0);
        }
        setModelStatus(s);
      });
      const isV2 = Boolean(response.summary);
      const derivedGhostRisk = isV2
        ? undefined
        : Math.max(0, 100 - (response.vibeCheck?.interestLevel ?? 50));

      if (!mountedRef.current) return;
      setResult(response);
      setShowResults(true);
      // Persist the analysis so a refresh lands back on results, not a blank form.
      try {
        if (authUser?.uid) {
          sessionStorage.setItem(
            `quick_last_result_${authUser.uid}`,
            JSON.stringify({ v: 2, savedAt: Date.now(), result: response })
          );
        }
      } catch {
        // Quota exceeded — results still work in memory for this visit
      }
      runWellbeingCheck(); if (!(activeTone in toneMap)) setActiveTone("Real"); try { sessionStorage.removeItem("quick_screenshots"); if (authUser?.uid) sessionStorage.removeItem(`quick_screenshots_${authUser.uid}`); } catch {}
      haptics.success();

      if (appSettings.autoLearnVoice && screenshots.length > 0) {
        const learnImages = screenshots.slice(0, 10).map((src) => {
          const m = src.match(/^data:([^;]+);base64,/);
          return {
            mimeType: m ? m[1] : "image/webp" as string,
            data: src.includes(",") ? src.split(",")[1] : src,
          };
        });
        void triggerPassiveVoiceLearning(learnImages, (updatedProfile, newCount) => {
          if (!mountedRef.current) return;
          applyLearnedProfile(updatedProfile);
          if (newCount && newCount > 0) {
            toast(`writing style updated · learned ${newCount} new tell${newCount > 1 ? "s" : ""}`, "success");
          }
        });
      }

      if (authUser?.uid) {
        void (async () => {
          try { logSession(authUser.uid, "quick", undefined, derivedGhostRisk); } catch { /* non-blocking */ }
          // Upload screenshots to R2 for durable history. Never fall back to inline
          // data URLs: if media saving fails, save the text-only result and say so.
          let storedImageRefs: string[] | undefined = undefined;
          let mediaSaveFailed = false;
          try {
            if (screenshots.length > 0) {
              const uploadable = screenshots.map((src) => {
                const m = src.match(/^data:([^;]+);base64,/);
                return {
                  mimeType: m ? m[1] : "image/webp",
                  data: src.includes(",") ? src.split(",")[1] : src,
                };
              });
              storedImageRefs = await uploadQuickImagesToR2(uploadable);
            }
          } catch {
            storedImageRefs = undefined;
            mediaSaveFailed = true;
          }
          const historyScreenshots = storedImageRefs && storedImageRefs.length > 0 ? storedImageRefs : [];
          const sessionResult = {
            v: 2,
            request: {
              screenshots: historyScreenshots,
              theirMessage,
              goal: screenshots.length > 0 ? goal.trim() || undefined : undefined,
              yourDraft,
              context,
            },
            response, vibeCheck: response.vibeCheck, suggestions: response.suggestions,
          };
          const sessionOptions = {
            client_request_id: crypto.randomUUID(), mode: "quick" as const,
            headline: response.summary || response.proTip || "Quick analysis",
            ghost_risk: derivedGhostRisk,
            message_count: response.extractedUnrepliedMessages?.length || 1,
          };
          let queued = false;
          try {
            await createSession(authUser.uid, sessionResult, sessionOptions);
          } catch {
            queued = true;
            queuePendingSession(authUser.uid, sessionResult, sessionOptions);
          }
          if (!mountedRef.current) return;
          if (queued) {
            setSaveState({
              status: "queued",
              note: mediaSaveFailed
                ? "Couldn’t reach History — saved locally without screenshots and will sync when online."
                : "Couldn’t reach History — saved locally and will sync when online.",
            });
          } else if (mediaSaveFailed) {
            setSaveState({
              status: "saved",
              note: "Reply saved without screenshots — couldn’t save those images to History.",
            });
          } else {
            setSaveState({ status: "saved" });
          }
        })().catch(() => {
          if (mountedRef.current) {
            setSaveState({ status: "failed", note: "Couldn’t save to History — check your connection and try again." });
          }
        });
      }

      toast("Analysis complete", "success");
    } catch (error) {
      if (controller.signal.aborted) {
        if (mountedRef.current) {
          setSaveState(null);
          setAnalysisError(null);
        }
        return;
      }
      if (!mountedRef.current) return;
      const message = error instanceof Error && error.message
        ? error.message
        : "Couldn’t finish the analysis. Please try again.";
      setSaveState(null);
      setAnalysisError(message);
      toast(message, "error");
      haptics.error();
    } finally {
      clearInterval(loadingTimer);
      if (analysisAbortRef.current === controller) analysisAbortRef.current = null;
      if (mountedRef.current) setIsLoading(false);
    }
  };

  const handleCancelAnalysis = () => {
    const controller = analysisAbortRef.current;
    if (!controller) return;
    analysisAbortRef.current = null;
    controller.abort();
    haptics.light();
    toast("Analysis canceled", "info");
  };

  const handleRedo = () => {
    setShowResults(false);
    setResult(null);
    setTheirMessage("");
    setGoal("");
    setYourDraft("");
    setScreenshots([]);
    setAnalysisError(null);
    setSaveState(null);
    try {
      if (authUser?.uid) sessionStorage.removeItem(`quick_last_result_${authUser.uid}`);
    } catch {
      // ignore
    }
    setCursor({ Real: 0, Smooth: 0, Playful: 0, Bold: 0, "Your Style": 0 });
    setFeedbackVotes({});
    setPicked({});
    updatePickedCopied(false);
    haptics.light();
  };

  const handleEdit = () => {
    // Go back to edit the input while keeping the current result reachable
    // ("Back to results") for this visit. Clear the reload cache so a stale
    // result can't hijack the next visit after editing starts.
    setShowResults(false);
    setAnalysisError(null);
    try {
      if (authUser?.uid) sessionStorage.removeItem(`quick_last_result_${authUser.uid}`);
    } catch {
      // ignore
    }
    setFeedbackVotes({});
    haptics.light();
  };

  const handleConfirmAction = () => {
    if (confirmAction === "redo") handleRedo();
    else if (confirmAction === "edit") handleEdit();
    setConfirmAction(null);
    haptics.light();
  };

  const situationFade = useScrollFade();
  const toneFade = useScrollFade();
  const personaFade = useScrollFade();
  const screenshotsFade = useScrollFade();

  const handleCopy = async (text: string, key: string): Promise<boolean> => {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast("Couldn’t copy — select the reply text to copy manually.", "error");
      return false;
    }
    setCopiedKey(key);
    haptics.success();
    toast("Copied to clipboard", "success");
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
    return true;
  };

  const handleTogglePick = (bubbleIdx: number, text: string) => {
    const key = `pick-${activeTone}-${cursor[activeTone]}-${bubbleIdx}`;
    haptics.light();
    setPicked((prev) => {
      if (prev[key]) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: { tone: activeTone, variation: cursor[activeTone], text } };
    });
    updatePickedCopied(false);
  };

  const pickedItems = useMemo(
    () =>
      Object.entries(picked).map(([key, v]) => ({
        key,
        tone: v.tone,
        text: v.text,
      })),
    [picked]
  );

  const handleCopyPicked = async () => {
    if (pickedItems.length === 0) return;
    const ok = await handleCopy(pickedItems.map((p) => p.text).join("\n\n"), "picked-copy-all");
    updatePickedCopied(ok);
  };

  const handleFeedback = (rating: "helpful" | "off", bubbleIdx?: number) => {
    if (!authUser?.uid || !result) return;
    // One vote per bubble — changing it overrides the previous vote.
    const key = `fb-${activeTone}-${cursor[activeTone]}-${bubbleIdx ?? "all"}`;
    const previousVote = feedbackVotes[key];
    if (previousVote === rating) return;
    setFeedbackVotes((prev) => ({ ...prev, [key]: rating }));
    const suggestionType = feedbackTypeMap[activeTone] as any;
    saveFeedback(authUser.uid, {
      source: "quick",
      suggestionType,
      rating,
      context,
      theirEnergy: result.vibeCheck?.theirEnergy,
      recommendedAction: result.recommendedAction,
    });

    const successToast = rating === "helpful" ? "Saved as helpful" : "Got it, we will calibrate";
    if (!userId) {
      toast(successToast, "success");
      return;
    }
    void submitFeedback({
      user_id: userId,
      source: "quick",
      suggestion_type: suggestionType,
      rating: rating === "helpful" ? 1 : -1,
      metadata: {
        tone: activeTone,
        variation: cursor[activeTone],
        bubble: bubbleIdx ?? null,
        recommendedAction: result.recommendedAction,
      },
    }).then(() => {
      if (mountedRef.current) toast(successToast, "success");
    }).catch((err) => {
      console.error("Failed to submit feedback:", err);
      if (!mountedRef.current) return;
      setFeedbackVotes((prev) => {
        if (prev[key] !== rating) return prev;
        const next = { ...prev };
        if (previousVote) next[key] = previousVote;
        else delete next[key];
        return next;
      });
      toast("Couldn’t save that vote — try again.", "error");
    });
  };

  // Auto-resize restored textareas (capped, scroll inside long pastes)
  const theirMessageRef = useRef<HTMLTextAreaElement | null>(null);
  const yourDraftRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    resizeQuickTextarea(theirMessageRef.current);
    resizeQuickTextarea(goalRef.current);
    resizeQuickTextarea(yourDraftRef.current);
  }, [showResults, screenshots.length, theirMessage, goal, yourDraft]);

  const runDictationTranscription = async (blob: Blob, target: "theirMessage" | "goal" | "yourDraft") => {
    const controller = new AbortController();
    dictationAbortRef.current = controller;
    setDictationTranscribing(true);
    setDictationError(null);
    try {
      const result = await transcribeAudio(blob, "dictation", controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      const text = (result.transcript || result.cleanedTranscript || "").trim();
      if (!text) {
        setDictationError("Didn’t catch any clear words — try again.");
        return;
      }
      const cursor = dictationCursorRef.current;
      let nextCursor = 0;
      if (target === "theirMessage") {
        const inserted = insertTranscriptAt(theirMessageTextRef.current, text, cursor);
        nextCursor = inserted.cursor;
        setTheirMessage(inserted.next);
      } else if (target === "goal") {
        const inserted = insertTranscriptAt(goalTextRef.current, text, cursor);
        nextCursor = inserted.cursor;
        setGoal(inserted.next);
      } else {
        const inserted = insertTranscriptAt(yourDraftTextRef.current, text, cursor);
        nextCursor = inserted.cursor;
        setYourDraft(inserted.next);
        setShowDraftInput(true);
      }
      lastFocusedFieldRef.current = target;
      haptics.success();
      setDictationTarget(null);
      dictationTargetRef.current = null;
      dictationCursorRef.current = null;
      requestAnimationFrame(() => {
        const el =
          target === "theirMessage"
            ? theirMessageRef.current
            : target === "goal"
            ? goalRef.current
            : yourDraftRef.current;
        if (!el) return;
        resizeQuickTextarea(el);
        el.focus();
        try {
          el.setSelectionRange(nextCursor, nextCursor);
        } catch {
          // ignore
        }
      });
    } catch (err: any) {
      if (controller.signal.aborted) return;
      const msg =
        err?.message && err.message !== "Transcription failed"
          ? err.message
          : "Couldn’t transcribe that recording. Try again.";
      if (mountedRef.current) setDictationError(msg);
    } finally {
      if (dictationAbortRef.current === controller) {
        dictationAbortRef.current = null;
        if (mountedRef.current) setDictationTranscribing(false);
      }
    }
  };

  const handleMicPress = async (field: "theirMessage" | "goal" | "yourDraft") => {
    if (dictationStartingRef.current || dictationTranscribing) return;
    if (dictationRecording) {
      if (dictationTargetRef.current !== field) return;
      haptics.light();
      try {
        const blob = await stopDictationRecording();
        if (!mountedRef.current) return;
        if (!blob || blob.size < 64) {
          setDictationError("Didn’t catch any audio — try again.");
          return;
        }
        await runDictationTranscription(blob, field);
      } catch {
        if (mountedRef.current) setDictationError("Couldn’t finish recording. Try again.");
      }
      return;
    }
    dictationStartingRef.current = true;
    dictationTargetRef.current = field;
    setDictationTarget(field);
    setDictationError(null);
    clearDictationRecording();
    const el =
      field === "theirMessage"
        ? theirMessageRef.current
        : field === "goal"
        ? goalRef.current
        : yourDraftRef.current;
    dictationCursorRef.current = typeof el?.selectionStart === "number" ? el.selectionStart : null;
    if (field === "yourDraft") setShowDraftInput(true);
    haptics.light();
    try {
      await startDictationRecording();
    } catch {
      if (mountedRef.current) setDictationError("Couldn’t access the microphone. You can still type.");
    } finally {
      dictationStartingRef.current = false;
    }
  };

  const cancelDictation = () => {
    const controller = dictationAbortRef.current;
    if (controller) {
      dictationAbortRef.current = null;
      controller.abort();
    }
    setDictationTranscribing(false);
    if (dictationRecording) {
      void stopDictationRecording().then(() => clearDictationRecording()).catch(() => {});
    } else {
      clearDictationRecording();
    }
    setDictationError(null);
    setDictationTarget(null);
    dictationTargetRef.current = null;
    dictationCursorRef.current = null;
    haptics.light();
  };

  const dismissDictationError = () => {
    setDictationError(null);
    clearDictationRecording();
    setDictationTarget(null);
    dictationTargetRef.current = null;
  };

  const dictationBusy = dictationRecording || dictationTranscribing;
  const dictationErrorText = dictationError || recorderError;
  const analyzeBarBottom =
    keyboardInset > 0
      ? `calc(${keyboardInset}px + 8px)`
      : "calc(76px + env(safe-area-inset-bottom, 0px))";
  const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
  const isCoarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="relative min-h-screen pb-[72px]"
      style={{ backgroundColor: "#F5EFE6" }}
    >
      <GrainOverlay />
      <div className="relative z-10 max-w-[430px] mx-auto">
        <div className="flex items-center justify-between px-5 pt-4 pb-2 relative">
          <button onClick={() => navigate("/chat")} className="cursor-pointer flex items-center justify-center fade-press relative z-10" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}>
            <ChevronLeft size={22} strokeWidth={1.8} color="#1A1208" />
          </button>
          <p className="absolute left-1/2 -translate-x-1/2" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 600, color: "#1A1208", paddingBottom: 2 }}>
            Quick Mode
          </p>
          <div className="relative z-10 flex items-center justify-end gap-2" style={{ minWidth: 96 }}>
            {showResults && (
              <>
                <button
                  onClick={() => setConfirmAction("edit")}
                  className="cursor-pointer flex items-center gap-1"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                    color: "rgba(26,18,8,0.55)",
                    background: "none",
                    border: "none",
                  }}
                >
                  <Pencil size={13} strokeWidth={2} />
                  Edit
                </button>
                <button
                  onClick={() => setConfirmAction("redo")}
                  className="cursor-pointer"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 14,
                    fontWeight: 500,
                    color: "#C8522A",
                    background: "none",
                    border: "none",
                  }}
                >
                  Redo
                </button>
              </>
            )}
          </div>
        </div>

        {!showResults && !isLoading ? (
          <div className="px-5 pb-[140px]">
            <div className="mt-4">
              <h2 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 30, fontWeight: 700, fontStyle: "italic", color: "#1A1208", lineHeight: 1.2 }}>
                Drop their message.
              </h2>
              {result && (
                <button
                  type="button"
                  onClick={() => setShowResults(true)}
                  className="mt-1.5 cursor-pointer inline-flex items-center gap-1 fade-press"
                  style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#C8522A", background: "none", border: "none", padding: 0 }}
                >
                  <ChevronLeft size={14} strokeWidth={2} /> Back to results
                </button>
              )}
            </div>

            {analysisError && (
              <div
                role="alert"
                className="mt-3 flex items-center gap-3 px-4 py-3"
                style={{ backgroundColor: "#F5E8E0", borderRadius: 14 }}
              >
                <p className="flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#A8401C", lineHeight: 1.45 }}>
                  {analysisError}
                </p>
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  className="shrink-0 cursor-pointer"
                  style={{
                    minHeight: 44,
                    padding: "0 14px",
                    borderRadius: 22,
                    border: "1px solid #D8A08C",
                    backgroundColor: "#FDFAF5",
                    color: "#A8401C",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  Retry
                </button>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept={isAndroid ? undefined : "image/*"}
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                void handleUpload(e.target.files);
              }}
            />

            <button
              type="button"
              disabled={screenshots.length >= MAX_QUICK_SCREENSHOTS || processingImages}
              onClick={() => {
                if (screenshots.length >= MAX_QUICK_SCREENSHOTS || processingImages) return;
                fileInputRef.current?.click();
              }}
              className={`mt-5 w-full flex flex-col items-center justify-center ${
                screenshots.length >= MAX_QUICK_SCREENSHOTS || processingImages
                  ? "cursor-not-allowed opacity-70"
                  : "cursor-pointer hover-scale fade-press"
              }`}
              style={{
                height: 140,
                border: "2px dashed #B8AFA6",
                backgroundColor: "#FDFAF5",
                borderRadius: 20,
                boxShadow: "inset 0 2px 8px rgba(26,18,8,0.03)",
              }}
            >
              <Camera size={26} strokeWidth={1.8} color="#C8522A" />
              <p className="mt-2" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, color: "#1A1208" }}>
                {processingImages
                  ? "Processing screenshots…"
                  : screenshots.length >= MAX_QUICK_SCREENSHOTS
                  ? `${screenshots.length}/${MAX_QUICK_SCREENSHOTS} screenshots attached`
                  : screenshots.length > 0
                  ? `${screenshots.length} screenshot(s) attached`
                  : "Upload screenshot(s)"}
              </p>
              <p className="mt-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.45)" }}>
                {processingImages
                  ? "Reading images…"
                  : screenshots.length >= MAX_QUICK_SCREENSHOTS
                  ? "Remove one to add another"
                  : screenshots.length > 0
                  ? "Tap to add more"
                  : isCoarsePointer
                  ? "1–10 images supported • tap to pick from photos"
                  : "1–10 images supported • paste works too"}
              </p>
            </button>

            {screenshots.length > 0 && (
              <div
                ref={screenshotsFade.ref}
                className="flex gap-3 w-full -mt-1 pt-5 pl-1 pr-5 overflow-x-auto pb-4 no-scrollbar"
                style={screenshotsFade.style}
              >
                {screenshots.map((src, i) => (
                  <div key={i} className="relative shrink-0">
                    <img
                      src={src}
                      alt={`Screenshot ${i + 1}`}
                      loading="lazy"
                      decoding="async"
                      style={{
                        width: 120,
                        height: 160,
                        borderRadius: 20,
                        objectFit: "cover",
                        border: "1px solid #E8E0D4",
                        boxShadow: "0 4px 12px rgba(26, 18, 8, 0.08)"
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setScreenshots((prev) => prev.filter((_, idx) => idx !== i))}
                      aria-label={`Remove screenshot ${i + 1}`}
                      className="absolute flex items-center justify-center cursor-pointer fade-press"
                      style={{
                        top: -18,
                        right: -18,
                        width: 44,
                        height: 44,
                        borderRadius: 22,
                        background: "none",
                        border: "none",
                        padding: 0,
                        zIndex: 20
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="flex items-center justify-center shadow-lg"
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: "50%",
                          backgroundColor: "#C8522A",
                          border: "2px solid #FDFAF5",
                        }}
                      >
                        <X size={14} strokeWidth={2.5} color="#FFFFFF" />
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center gap-3 mt-4">
              <div className="flex-1" style={{ height: 1, backgroundColor: '#E8E0D4' }} />
              <span className="shrink-0 text-center" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, letterSpacing: '0.15em', color: 'rgba(26,18,8,0.55)', textTransform: 'uppercase' }}>
                OR TYPE IT OUT
              </span>
              <div className="flex-1" style={{ height: 1, backgroundColor: '#E8E0D4' }} />
            </div>

            <div className="mt-4 relative">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="quick-their-message" className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", color: "rgba(26,18,8,0.55)", textTransform: "uppercase" }}>Their message / context</label>
                <button
                  type="button"
                  onClick={() => void handleMicPress("theirMessage")}
                  disabled={dictationBusy && dictationTarget !== "theirMessage"}
                  aria-label={
                    dictationRecording && dictationTarget === "theirMessage"
                      ? "Stop recording and transcribe"
                      : dictationTranscribing && dictationTarget === "theirMessage"
                      ? "Transcribing audio"
                      : "Dictate their message"
                  }
                  aria-pressed={dictationRecording && dictationTarget === "theirMessage"}
                  className="cursor-pointer shrink-0 flex items-center justify-center transition-colors fade-press"
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    border: dictationRecording && dictationTarget === "theirMessage" ? "1px solid #C8522A" : "1px solid #E8E0D4",
                    backgroundColor: dictationRecording && dictationTarget === "theirMessage" ? "#F5E8E0" : "#FDFAF5",
                    color: dictationRecording && dictationTarget === "theirMessage" ? "#C8522A" : "rgba(26,18,8,0.55)",
                    opacity: dictationBusy && dictationTarget !== "theirMessage" ? 0.35 : 1,
                  }}
                >
                  {dictationRecording && dictationTarget === "theirMessage" ? (
                    <Square size={14} fill="#C8522A" color="#C8522A" />
                  ) : dictationTranscribing && dictationTarget === "theirMessage" ? (
                    <span className="w-4 h-4 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                  ) : (
                    <Mic size={18} strokeWidth={1.8} />
                  )}
                </button>
              </div>
              <textarea
                id="quick-their-message"
                ref={theirMessageRef}
                value={theirMessage}
                onFocus={() => {
                  lastFocusedFieldRef.current = "theirMessage";
                }}
                onChange={(e) => {
                  setTheirMessage(e.target.value);
                  resizeQuickTextarea(e.currentTarget);
                }}
                placeholder="Paste what they sent, or describe the situation..."
                className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[14px] border border-[#E8E0D4] p-3 text-[15px] text-[#1A1208] transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20 shadow-sm"
                style={{
                  minHeight: 80,
                  maxHeight: MAX_TEXTAREA_HEIGHT,
                  fontFamily: "'DM Sans', sans-serif",
                }}
              />
              {dictationTarget === "theirMessage" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                <div
                  className="mt-2 flex items-center justify-between gap-2"
                  role={dictationErrorText ? "alert" : "status"}
                  aria-live="polite"
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                    {dictationErrorText
                      ? dictationErrorText
                      : dictationTranscribing
                      ? "Transcribing…"
                      : `Recording… ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                  </p>
                  {dictationErrorText ? (
                    <button
                      type="button"
                      onClick={dismissDictationError}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                    >
                      Dismiss
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={cancelDictation}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              )}
            </div>

            {screenshots.length > 0 && (
              <div className="mt-3 relative">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="quick-goal" className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", color: "rgba(26,18,8,0.55)", textTransform: "uppercase" }}>
                    Your goal / direction (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleMicPress("goal")}
                    disabled={dictationBusy && dictationTarget !== "goal"}
                    aria-label={
                      dictationRecording && dictationTarget === "goal"
                        ? "Stop recording and transcribe"
                        : dictationTranscribing && dictationTarget === "goal"
                        ? "Transcribing audio"
                        : "Dictate your goal"
                    }
                    aria-pressed={dictationRecording && dictationTarget === "goal"}
                    className="cursor-pointer shrink-0 flex items-center justify-center transition-colors fade-press"
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      border: dictationRecording && dictationTarget === "goal" ? "1px solid #C8522A" : "1px solid #E8E0D4",
                      backgroundColor: dictationRecording && dictationTarget === "goal" ? "#F5E8E0" : "#FDFAF5",
                      color: dictationRecording && dictationTarget === "goal" ? "#C8522A" : "rgba(26,18,8,0.55)",
                      opacity: dictationBusy && dictationTarget !== "goal" ? 0.35 : 1,
                    }}
                  >
                    {dictationRecording && dictationTarget === "goal" ? (
                      <Square size={14} fill="#C8522A" color="#C8522A" />
                    ) : dictationTranscribing && dictationTarget === "goal" ? (
                      <span className="w-4 h-4 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                    ) : (
                      <Mic size={18} strokeWidth={1.8} />
                    )}
                  </button>
                </div>
                <p className="mb-2" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.45)" }}>
                  Extra context for Quick Mode — won&apos;t be echoed in replies
                </p>
                <textarea
                  id="quick-goal"
                  ref={goalRef}
                  value={goal}
                  onFocus={() => {
                    lastFocusedFieldRef.current = "goal";
                  }}
                  onChange={(e) => {
                    setGoal(e.target.value);
                    resizeQuickTextarea(e.currentTarget);
                  }}
                  placeholder="e.g., match her energy, tease her about taking 3 days, pivot toward drinks this week..."
                  className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[14px] border border-[#E8E0D4] p-3 text-[15px] text-[#1A1208] transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20 shadow-sm"
                  style={{
                    minHeight: 80,
                    maxHeight: MAX_TEXTAREA_HEIGHT,
                    fontFamily: "'DM Sans', sans-serif",
                  }}
                />
                {dictationTarget === "goal" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                  <div
                    className="mt-2 flex items-center justify-between gap-2"
                    role={dictationErrorText ? "alert" : "status"}
                    aria-live="polite"
                  >
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                      {dictationErrorText
                        ? dictationErrorText
                        : dictationTranscribing
                        ? "Transcribing…"
                        : `Recording… ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                    </p>
                    {dictationErrorText ? (
                      <button
                        type="button"
                        onClick={dismissDictationError}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                      >
                        Dismiss
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={cancelDictation}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="mt-3 relative">
              {!showDraftInput && !yourDraft.trim() ? (
                <button
                  onClick={() => setShowDraftInput(true)}
                  className="cursor-pointer"
                  style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#C8522A", background: "none", border: "none", padding: 0 }}
                >
                  + Test a draft you&apos;re thinking of sending
                </button>
              ) : (
                <>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="quick-your-draft" className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", color: "rgba(26,18,8,0.55)", textTransform: "uppercase" }}>
                  Your tentative draft <span style={{ color: "rgba(26,18,8,0.35)", textTransform: "lowercase", letterSpacing: "normal" }}>(we&apos;ll critique it honestly in The Read)</span>
                </label>
                <button
                  type="button"
                  onClick={() => void handleMicPress("yourDraft")}
                  disabled={dictationBusy && dictationTarget !== "yourDraft"}
                  aria-label={
                    dictationRecording && dictationTarget === "yourDraft"
                      ? "Stop recording and transcribe"
                      : dictationTranscribing && dictationTarget === "yourDraft"
                      ? "Transcribing audio"
                      : "Dictate your draft"
                  }
                  aria-pressed={dictationRecording && dictationTarget === "yourDraft"}
                  className="cursor-pointer shrink-0 flex items-center justify-center transition-colors fade-press"
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    border: dictationRecording && dictationTarget === "yourDraft" ? "1px solid #C8522A" : "1px solid #E8E0D4",
                    backgroundColor: dictationRecording && dictationTarget === "yourDraft" ? "#F5E8E0" : "#FDFAF5",
                    color: dictationRecording && dictationTarget === "yourDraft" ? "#C8522A" : "rgba(26,18,8,0.55)",
                    opacity: dictationBusy && dictationTarget !== "yourDraft" ? 0.35 : 1,
                  }}
                >
                  {dictationRecording && dictationTarget === "yourDraft" ? (
                    <Square size={14} fill="#C8522A" color="#C8522A" />
                  ) : dictationTranscribing && dictationTarget === "yourDraft" ? (
                    <span className="w-4 h-4 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                  ) : (
                    <Mic size={18} strokeWidth={1.8} />
                  )}
                </button>
              </div>
              <textarea
                id="quick-your-draft"
                ref={yourDraftRef}
                value={yourDraft}
                onFocus={() => {
                  lastFocusedFieldRef.current = "yourDraft";
                }}
                onChange={(e) => {
                  setYourDraft(e.target.value);
                  resizeQuickTextarea(e.currentTarget);
                }}
                placeholder="What are you thinking of saying?"
                className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[14px] border border-[#E8E0D4] p-3 text-[15px] text-[#1A1208] transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20 shadow-sm"
                style={{
                  minHeight: 80,
                  maxHeight: MAX_TEXTAREA_HEIGHT,
                  fontFamily: "'DM Sans', sans-serif",
                }}
              />
              {dictationTarget === "yourDraft" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                <div
                  className="mt-2 flex items-center justify-between gap-2"
                  role={dictationErrorText ? "alert" : "status"}
                  aria-live="polite"
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                    {dictationErrorText
                      ? dictationErrorText
                      : dictationTranscribing
                      ? "Transcribing…"
                      : `Recording… ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                  </p>
                  {dictationErrorText ? (
                    <button
                      type="button"
                      onClick={dismissDictationError}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                    >
                      Dismiss
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={cancelDictation}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.5)" }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              )}
                </>
              )}
            </div>

            <div className="mt-4">
              <label className="block mb-2 flex items-center gap-1.5" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", color: "rgba(26,18,8,0.55)", textTransform: "uppercase" }}>
                <Tag size={14} color="#C8522A" />
                Situation
              </label>
              <div
                ref={situationFade.ref}
                className="flex gap-2 w-full overflow-x-auto pb-2 no-scrollbar"
                style={situationFade.style}
              >
                {contextOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={context === opt.value}
                    onClick={() => {
                      setContext(opt.value);
                      haptics.light();
                    }}
                    className="cursor-pointer transition-colors"
                    style={{
                      height: 44,
                      borderRadius: 12,
                      padding: "0 14px",
                      backgroundColor: context === opt.value ? "#1A1208" : "transparent",
                      color: context === opt.value ? "#FFFFFF" : "rgba(26, 18, 8, 0.55)",
                      border: context === opt.value ? "1px solid #1A1208" : "1px solid #E8E0D4",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: "0.05em",
                      textTransform: "uppercase",
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="sticky z-30 px-5 mt-6"
              style={{
                bottom: analyzeBarBottom,
                background: "linear-gradient(to top, #F5EFE6 70%, rgba(245,239,230,0))",
                paddingTop: 12,
                paddingBottom: 8,
                marginLeft: -20,
                marginRight: -20,
                paddingLeft: 20,
                paddingRight: 20,
              }}
            >
              <div className="max-w-[430px] mx-auto">
                {showPromptCount && (
                  <p
                    role="status"
                    style={{
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12,
                      color: promptTooLong ? "#A8401C" : "rgba(26,18,8,0.45)",
                      textAlign: "right",
                      marginBottom: 6,
                    }}
                  >
                    {promptChars.toLocaleString()} / {QUICK_PROMPT_LIMIT.toLocaleString()}
                    {promptTooLong ? " — shorten it a little" : " characters"}
                  </p>
                )}
                <button
                  onClick={() => void handleAnalyze()}
                  disabled={!canAnalyze}
                  className="w-full transition-colors fade-press"
                  style={{
                    height: 52,
                    borderRadius: 100,
                    backgroundColor: !canAnalyze ? "#E8E0D4" : "#C8522A",
                    color: !canAnalyze ? "rgba(26,18,8,0.35)" : "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 15,
                    fontWeight: 600,
                    border: "none",
                    cursor: !canAnalyze ? "not-allowed" : "pointer",
                    boxShadow: !canAnalyze ? "none" : "0 4px 16px rgba(200, 82, 42, 0.3)",
                    opacity: 1,
                    transition: "all 0.2s ease",
                  }}
                >
                  Analyze →
                </button>
              </div>
            </div>
          </div>
        ) : isLoading ? (
          <div className="px-5 mt-6 pb-[160px]">
            <div role="status" aria-live="polite">
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.45)", letterSpacing: "0.12em", textTransform: "uppercase" }}>
                {loadingLineForElapsed(loadingLines, loadingElapsed)}
              </p>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.35)", marginTop: 6 }}>
                {modelStatus && modelStatus.attempt > 1
                  ? `trying another angle · ${loadingElapsed}s`
                  : `${modelStatus?.effort === "xhigh" ? "deep thinking" : "thinking"} · ${loadingElapsed}s`}
              </p>
            </div>
            <button type="button" onClick={handleCancelAnalysis} style={{ marginTop: 16, padding: "10px 18px", border: "1px solid #D8CCBC", borderRadius: 20 }}>Cancel analysis</button>
            <div className="flex gap-2 mt-4 overflow-hidden">
              <Skeleton className="h-10 w-24" style={{ borderRadius: 100 }} />
              <Skeleton className="h-10 w-16" style={{ borderRadius: 100 }} />
              <Skeleton className="h-10 w-20" style={{ borderRadius: 100 }} />
            </div>
            <div className="mt-4">
              <Skeleton className="h-2.5 w-40 mb-3" />
              <div className="flex justify-end">
                <Skeleton className="h-9 w-3/4 mb-2" style={{ borderRadius: 12 }} />
              </div>
              <div className="flex justify-end">
                <Skeleton className="h-9 w-2/3" style={{ borderRadius: 12 }} />
              </div>
            </div>
            <div className="flex gap-2 mt-4 overflow-hidden">
              <Skeleton className="h-8 w-24" style={{ borderRadius: 8 }} />
              <Skeleton className="h-8 w-20" style={{ borderRadius: 8 }} />
              <Skeleton className="h-8 w-32" style={{ borderRadius: 8 }} />
            </div>
          </div>
        ) : (
          <div className="px-5 pb-24" ref={resultsTopRef}>
            {showWaitBanner && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className="mt-4 relative flex items-start gap-3 px-4 py-3"
                style={{ backgroundColor: "#FEF3E2", borderRadius: 16, border: "1px solid rgba(212,168,83,0.25)" }}
              >
                <Clock size={18} strokeWidth={1.8} color="#B8860B" style={{ marginTop: 2, flexShrink: 0 }} />
                <div className="flex-1 pr-6">
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, letterSpacing: "0.12em", color: "#7A5400", textTransform: "uppercase" }}>
                    Don't reply yet
                  </p>
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5, marginTop: 3 }}>
                    {waitMessage || "Give it a beat before sending — read below first."}
                  </p>
                  {waitMessage && (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontStyle: "italic", color: "rgba(26,18,8,0.5)", lineHeight: 1.4, marginTop: 3 }}>
                      Your replies are ready below — give it a beat, then send.
                    </p>
                  )}
                </div>
                <button
                  onClick={() => setWaitDismissed(true)}
                  aria-label="Dismiss this reminder"
                  className="cursor-pointer absolute top-1 right-1"
                  style={{ width: 44, height: 44, borderRadius: 22, background: "none", border: "none", display: "flex", alignItems: "center", justifyContent: "center", color: "rgba(122,90,8,0.8)" }}
                >
                  <X size={15} strokeWidth={2.2} />
                </button>
              </motion.div>
            )}

            {isDegraded && (
              <div className="mt-3 px-4 py-3 flex items-center justify-between gap-3" style={{ backgroundColor: "#F5E8E0", borderRadius: 16 }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", lineHeight: 1.5, margin: 0 }}>
                  The read came back thin — take these with salt, or try again.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    haptics.light();
                    void handleAnalyze();
                  }}
                  className="cursor-pointer shrink-0"
                  style={{
                    height: 36,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "1px solid rgba(168,64,28,0.25)",
                    backgroundColor: "#FDFAF5",
                    color: "#A8401C",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  Try again
                </button>
              </div>
            )}

            {saveState && (
              <div
                className="mt-3 flex items-center justify-between gap-3 px-4 py-2.5"
                role={saveState.status === "failed" ? "alert" : "status"}
                aria-live="polite"
                style={{
                  backgroundColor: saveState.status === "failed" ? "#F5E8E0" : "#FDFAF5",
                  borderRadius: 14,
                  border: "1px solid #E8E0D4",
                }}
              >
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: saveState.status === "failed" ? "#A8401C" : "rgba(26,18,8,0.55)", lineHeight: 1.45, margin: 0 }}>
                  {saveState.status === "saving"
                    ? "Saving to History…"
                    : saveState.status === "saved"
                    ? saveState.note || "Saved to History"
                    : saveState.status === "queued"
                    ? saveState.note || "Couldn’t reach History — saved locally and will sync when online."
                    : saveState.note}
                </p>
                {authUser?.uid && saveState.status === "saved" && (
                  <button
                    type="button"
                    onClick={() => navigate("/history")}
                    className="shrink-0 cursor-pointer fade-press"
                    style={{
                      minHeight: 44,
                      padding: "0 4px",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12,
                      fontWeight: 600,
                      color: "#C8522A",
                      background: "none",
                      border: "none",
                    }}
                  >
                    History
                  </button>
                )}
              </div>
            )}

            {readSummary && (
              <div className="mt-3">
                <FriendSummaryCard
                  summary={readSummary}
                  shouldWait={Boolean(result?.shouldWait)}
                  extractedUnrepliedMessages={result?.extractedUnrepliedMessages ?? []}
                />
              </div>
            )}

            <div
              className="sticky z-20 -mx-5 px-5 pt-1 pb-1"
              style={{ top: "env(safe-area-inset-top, 0px)", backgroundColor: "#F5EFE6" }}
            >
              <ToneRail
                toneOptions={toneOptions}
                toneHasOptions={toneHasOptions}
                activeTone={activeTone}
                onSelectTone={(key) => {
                  setActiveTone(key);
                  haptics.light();
                }}
                showStyleTooltip={showStyleTooltip}
                onToggleStyleTooltip={(key) => setShowStyleTooltip((prev) => (prev ? null : key))}
                scrollFade={toneFade}
              />
            </div>

            <ReplyHeroCard
              selectedOption={selectedOption}
              optionCount={selectedOptions.length}
              activeTone={activeTone}
              cursor={cursor[activeTone]}
              copiedKey={copiedKey}
              prefersReducedMotion={prefersReducedMotion}
              onCopy={(text, key) => void handleCopy(text, key)}
              onFeedback={(rating, bubbleIdx) => handleFeedback(rating, bubbleIdx)}
              feedbackVotes={feedbackVotes}
              onTogglePick={(idx, text) => handleTogglePick(idx, text)}
              pickedKeys={picked}
              onSelectVariation={(i) => { haptics.light(); setCursor((prev) => ({ ...prev, [activeTone]: i })); }}
              onDragEnd={({ offset, velocity }) => {
                if (selectedOptions.length <= 1) return;
                const flick = Math.abs(offset.x) > 56 || (Math.abs(offset.x) > 24 && Math.abs(velocity.x) > 500);
                if (!flick) return;
                const dir = offset.x < 0 ? 1 : -1;
                haptics.light();
                setCursor((prev) => ({ ...prev, [activeTone]: (prev[activeTone] + dir + selectedOptions.length) % selectedOptions.length }));
              }}
            />

            {selectedOptions.length > 1 && (
              <div className="mt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-label="Previous variation"
                  onClick={() => {
                    haptics.light();
                    setCursor((prev) => ({
                      ...prev,
                      [activeTone]: (prev[activeTone] - 1 + selectedOptions.length) % selectedOptions.length,
                    }));
                  }}
                  className="cursor-pointer inline-flex items-center gap-1"
                  style={{
                    height: 44,
                    padding: "0 14px",
                    borderRadius: 12,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "transparent",
                    color: "rgba(26,18,8,0.6)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                  }}
                >
                  <ChevronLeft size={15} />
                  Prev
                </button>
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.45)" }}>
                  Variation {(cursor[activeTone] % selectedOptions.length) + 1} of {selectedOptions.length}
                </span>
                <button
                  type="button"
                  aria-label="Next variation"
                  onClick={() => {
                    haptics.light();
                    setCursor((prev) => ({
                      ...prev,
                      [activeTone]: (prev[activeTone] + 1) % selectedOptions.length,
                    }));
                  }}
                  className="cursor-pointer inline-flex items-center gap-1"
                  style={{
                    height: 44,
                    padding: "0 14px",
                    borderRadius: 12,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "transparent",
                    color: "rgba(26,18,8,0.6)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                  }}
                >
                  Next
                  <ChevronRight size={15} />
                </button>
              </div>
            )}

            <PickedTray
              items={pickedItems}
              copied={pickedCopied}
              onCopyAll={() => void handleCopyPicked()}
              onRemove={(key) => {
                setPicked((prev) => {
                  const next = { ...prev };
                  delete next[key];
                  return next;
                });
                updatePickedCopied(false);
              }}
              onClear={() => {
                setPicked({});
                updatePickedCopied(false);
              }}
            />

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction("edit")}
                className="cursor-pointer inline-flex items-center justify-center gap-1.5"
                style={{
                  flex: 1,
                  height: 44,
                  borderRadius: 12,
                  border: "1px solid #E8E0D4",
                  backgroundColor: "#FDFAF5",
                  color: "rgba(26,18,8,0.65)",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                <Pencil size={13} strokeWidth={2} />
                Edit input
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction("redo")}
                className="cursor-pointer"
                style={{
                  flex: 1,
                  height: 44,
                  borderRadius: 12,
                  border: "1px solid rgba(200,82,42,0.25)",
                  backgroundColor: "#FDFAF5",
                  color: "#C8522A",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                Start over
              </button>
            </div>

          </div>
        )}

        {confirmAction && (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center px-5"
            style={{ backgroundColor: "rgba(26,18,8,0.45)" }}
            onClick={() => setConfirmAction(null)}
          >
            <div
              className="w-full max-w-[390px]"
              style={{
                backgroundColor: "#FDFAF5",
                borderRadius: 24,
                padding: 24,
                boxShadow: "0 20px 60px rgba(26,18,8,0.2)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <p
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 28,
                  fontStyle: "italic",
                  color: "#1A1208",
                  lineHeight: 1.15,
                }}
              >
                {confirmAction === "redo" ? "Start over?" : "Back to input?"}
              </p>
              <p
                style={{
                  marginTop: 10,
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  color: "rgba(26,18,8,0.6)",
                  lineHeight: 1.6,
                }}
              >
                {confirmAction === "redo"
                  ? "This clears your message, goal, draft and screenshots. Anything saved in History stays put."
                  : "Your replies stay open while you edit — use Back to results to return."}
              </p>
              <div className="mt-5 flex flex-col gap-2">
                <button
                  onClick={handleConfirmAction}
                  style={{
                    height: 48,
                    borderRadius: 999,
                    border: "none",
                    backgroundColor: "#C8522A",
                    color: "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 14,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {confirmAction === "redo" ? "Start over" : "Back to input"}
                </button>
                <button
                  onClick={() => setConfirmAction(null)}
                  style={{
                    height: 48,
                    borderRadius: 999,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "transparent",
                    color: "rgba(26,18,8,0.65)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 14,
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  Keep my replies
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}








