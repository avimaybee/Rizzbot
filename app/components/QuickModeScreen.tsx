import { useEffect, useMemo, useRef, useState } from "react";
import { useSessionState } from "../utils/useSessionState";
import { useLocation, useNavigate } from "react-router";
import { motion, useReducedMotion } from "motion/react";
import {
  Camera,
  ChevronLeft,
  Clock,
  Mic,
  Pencil,
  Square,
  X,
} from "lucide-react";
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
  const location = useLocation();
  const { toast } = useToast();
  const { authUser, userProfile, userId, appSettings, applyLearnedProfile, runWellbeingCheck } = useAppContext();

  const [showResults, setShowResults] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [theirMessage, setTheirMessage] = useSessionState("quick_theirMessage", "", authUser?.uid);
  const [goal, setGoal] = useSessionState("quick_goal", "", authUser?.uid);
  const [yourDraft, setYourDraft] = useSessionState("quick_yourDraft", "", authUser?.uid);
  const [context, setContext] = useSessionState<ContextOption>("quick_context", "new", authUser?.uid);
  const [activeTone, setActiveTone] = useSessionState<Tone>("quick_tone", "Real", authUser?.uid);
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

  const availableTones = toneOptions.filter(({ key }) => toneHasOptions(key));
  const firstTone = availableTones[0]?.key;
  useEffect(() => {
    if (firstTone && !toneHasOptions(activeTone)) setActiveTone(firstTone);
  }, [firstTone, activeTone, result]);
  const waitMessage = result?.suggestions?.wait?.trim() || "";
  const showWaitBanner = Boolean(result && firstTone && (waitMessage || result.shouldWait) && !waitDismissed);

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
      ? `calc(${keyboardInset}px + 6px)`
      : "calc(4px + env(safe-area-inset-bottom, 0px))";
  const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
  const isCoarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, ease: "easeOut" }}
      className="relative min-h-screen pb-[env(safe-area-inset-bottom)]"
      style={{ backgroundColor: "#F5EFE6" }}
    >
      <GrainOverlay />
      <div className="relative z-10 max-w-[440px] mx-auto">
        <div
          className="flex items-center justify-between px-3 relative"
          style={{ height: 44, paddingTop: "env(safe-area-inset-top, 0px)" }}
        >
          <button
            aria-label="Back to chat"
            onClick={() => location.state?.fromChat ? navigate(-1) : navigate("/chat")}
            className="cursor-pointer flex items-center justify-center transition-transform active:scale-95 relative z-10"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: "#FDFAF5",
              border: "none",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.09)",
            }}
          >
            <ChevronLeft size={18} strokeWidth={2} color="#1A1208" />
          </button>
          <p
            className="absolute left-1/2 -translate-x-1/2"
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14.5,
              fontWeight: 600,
              letterSpacing: "-0.015em",
              color: "#1A1208",
            }}
          >
            Quick Mode
          </p>
          <div className="relative z-10 flex items-center justify-end gap-1" style={{ minWidth: 84 }}>
            {showResults && (
              <>
                <button
                  onClick={() => setConfirmAction("edit")}
                  className="cursor-pointer inline-flex items-center gap-1 px-2 h-8 rounded-lg hover:bg-black/5"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: "#6B5E52",
                    background: "none",
                    border: "none",
                  }}
                >
                  <Pencil size={12} strokeWidth={2} />
                  Edit
                </button>
                <button
                  onClick={() => setConfirmAction("redo")}
                  className="cursor-pointer px-2 h-8 rounded-lg hover:bg-[#F5E8E0]"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "#A8401C",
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
          <div className="px-3 pb-6">
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <h2
                style={{
                  fontFamily: "'Cormorant Garamond', Georgia, serif",
                  fontSize: 25,
                  fontWeight: 700,
                  fontStyle: "italic",
                  letterSpacing: "-0.02em",
                  color: "#1A1208",
                  lineHeight: 1.1,
                  margin: 0,
                }}
              >
                What did they say?
              </h2>
              {result && (
                <button
                  type="button"
                  onClick={() => setShowResults(true)}
                  className="cursor-pointer inline-flex items-center gap-0.5 shrink-0"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "#A8401C",
                    background: "none",
                    border: "none",
                    padding: "4px 2px",
                  }}
                >
                  <ChevronLeft size={13} strokeWidth={2.2} /> Results
                </button>
              )}
            </div>

            {analysisError && (
              <div
                role="alert"
                className="mt-2.5 flex items-center gap-2.5 px-3 py-2"
                style={{
                  backgroundColor: "#F5E8E0",
                  borderRadius: 11,
                  boxShadow: "0 0 0 1px rgba(168,64,28,0.18)",
                }}
              >
                <p className="flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#A8401C", lineHeight: 1.4, margin: 0 }}>
                  {analysisError}
                </p>
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  className="shrink-0 cursor-pointer"
                  style={{
                    height: 30,
                    padding: "0 11px",
                    borderRadius: 8,
                    border: "1px solid rgba(168,64,28,0.28)",
                    backgroundColor: "#FDFAF5",
                    color: "#A8401C",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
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
              className={`mt-2.5 w-full flex items-center gap-2.5 px-3.5 text-left transition-transform ${
                screenshots.length >= MAX_QUICK_SCREENSHOTS || processingImages
                  ? "cursor-not-allowed opacity-70"
                  : "cursor-pointer active:scale-[0.99]"
              }`}
              style={{
                height: screenshots.length ? 42 : 50,
                border: "1px dashed rgba(26,18,8,0.22)",
                backgroundColor: "#FDFAF5",
                borderRadius: 12,
              }}
            >
              <span
                className="flex items-center justify-center shrink-0"
                style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: "#F5E8E0" }}
              >
                <Camera size={16} strokeWidth={1.9} color="#A8401C" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208", lineHeight: 1.25 }}>
                  {processingImages
                    ? "Processing screenshots…"
                    : screenshots.length >= MAX_QUICK_SCREENSHOTS
                    ? `${screenshots.length}/${MAX_QUICK_SCREENSHOTS} screenshots attached`
                    : screenshots.length > 0
                    ? `${screenshots.length} screenshot${screenshots.length === 1 ? "" : "s"} attached`
                    : "Add screenshots"}
                </span>
                {!screenshots.length && (
                  <span className="block truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "#6B5E52", lineHeight: 1.25 }}>
                    {processingImages
                      ? "Reading images…"
                      : isCoarsePointer
                      ? "Choose up to 10 from your photos"
                      : "Choose or paste up to 10 images"}
                  </span>
                )}
              </span>
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#6B5E52", flexShrink: 0 }}>
                {screenshots.length > 0 ? `${screenshots.length}/${MAX_QUICK_SCREENSHOTS}` : "+"}
              </span>
            </button>

            {screenshots.length > 0 && (
              <div
                ref={screenshotsFade.ref}
                className="flex gap-2 w-full pt-2.5 pl-0.5 pr-4 overflow-x-auto pb-1 no-scrollbar"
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
                        width: 72,
                        height: 96,
                        borderRadius: 10,
                        objectFit: "cover",
                        boxShadow: "0 0 0 1px rgba(26,18,8,0.1), 0 2px 6px rgba(26,18,8,0.06)",
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setScreenshots((prev) => prev.filter((_, idx) => idx !== i))}
                      aria-label={`Remove screenshot ${i + 1}`}
                      className="absolute flex items-start justify-end cursor-pointer"
                      style={{
                        top: -6,
                        right: -6,
                        width: 28,
                        height: 28,
                        background: "none",
                        border: "none",
                        padding: 0,
                        zIndex: 20,
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="flex items-center justify-center"
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: "50%",
                          backgroundColor: "#1A1208",
                          border: "1.5px solid #F5EFE6",
                          boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
                        }}
                      >
                        <X size={11} strokeWidth={2.5} color="#FFFFFF" />
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-2.5 relative">
              <label
                htmlFor="quick-their-message"
                className="block mb-1 px-0.5"
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#56483C" }}
              >
                {screenshots.length ? "Extra context (optional)" : "Or paste their message"}
              </label>
              <div className="relative">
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
                  placeholder={screenshots.length ? "Anything missing from the chat?" : "What they sent or what happened…"}
                  className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[12px] py-2.5 pl-3 pr-11 text-[14.5px] leading-[1.42] text-[#1A1208] placeholder:text-[rgba(26,18,8,0.38)] transition-[box-shadow] duration-150 focus:shadow-[0_0_0_1.5px_rgba(168,64,28,0.45)]"
                  style={{
                    minHeight: 72,
                    maxHeight: MAX_TEXTAREA_HEIGHT,
                    fontFamily: "'DM Sans', sans-serif",
                    boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 1px 2px rgba(26,18,8,0.03)",
                  }}
                />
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
                  className="cursor-pointer absolute right-1.5 bottom-2 flex items-center justify-center transition-colors active:scale-95"
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    border: "none",
                    backgroundColor: dictationRecording && dictationTarget === "theirMessage" ? "#F5E8E0" : "transparent",
                    color: dictationRecording && dictationTarget === "theirMessage" ? "#A8401C" : "rgba(26,18,8,0.48)",
                    opacity: dictationBusy && dictationTarget !== "theirMessage" ? 0.35 : 1,
                  }}
                >
                  {dictationRecording && dictationTarget === "theirMessage" ? (
                    <Square size={12} fill="#A8401C" color="#A8401C" />
                  ) : dictationTranscribing && dictationTarget === "theirMessage" ? (
                    <span className="w-3.5 h-3.5 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                  ) : (
                    <Mic size={16} strokeWidth={1.9} />
                  )}
                </button>
              </div>
              {dictationTarget === "theirMessage" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                <div
                  className="mt-1.5 flex items-center justify-between gap-2 px-0.5"
                  role={dictationErrorText ? "alert" : "status"}
                  aria-live="polite"
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                    {dictationErrorText
                      ? dictationErrorText
                      : dictationTranscribing
                      ? "Transcribing…"
                      : `Recording ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                  </p>
                  {dictationErrorText ? (
                    <button
                      type="button"
                      onClick={dismissDictationError}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                    >
                      Dismiss
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={cancelDictation}
                      className="cursor-pointer shrink-0"
                      style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              )}
            </div>

            {screenshots.length > 0 && (
              <div className="mt-2.5 relative">
                <label
                  htmlFor="quick-goal"
                  className="block mb-1 px-0.5"
                  style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#56483C" }}
                >
                  Direction (optional)
                </label>
                <div className="relative">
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
                    placeholder="e.g., keep it casual, tease lightly, pivot to drinks…"
                    className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[12px] py-2 pl-3 pr-11 text-[14px] leading-[1.42] text-[#1A1208] placeholder:text-[rgba(26,18,8,0.38)] transition-[box-shadow] duration-150 focus:shadow-[0_0_0_1.5px_rgba(168,64,28,0.45)]"
                    style={{
                      minHeight: 54,
                      maxHeight: MAX_TEXTAREA_HEIGHT,
                      fontFamily: "'DM Sans', sans-serif",
                      boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 1px 2px rgba(26,18,8,0.03)",
                    }}
                  />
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
                    className="cursor-pointer absolute right-1.5 bottom-2 flex items-center justify-center transition-colors active:scale-95"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      border: "none",
                      backgroundColor: dictationRecording && dictationTarget === "goal" ? "#F5E8E0" : "transparent",
                      color: dictationRecording && dictationTarget === "goal" ? "#A8401C" : "rgba(26,18,8,0.48)",
                      opacity: dictationBusy && dictationTarget !== "goal" ? 0.35 : 1,
                    }}
                  >
                    {dictationRecording && dictationTarget === "goal" ? (
                      <Square size={12} fill="#A8401C" color="#A8401C" />
                    ) : dictationTranscribing && dictationTarget === "goal" ? (
                      <span className="w-3.5 h-3.5 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                    ) : (
                      <Mic size={16} strokeWidth={1.9} />
                    )}
                  </button>
                </div>
                {dictationTarget === "goal" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                  <div
                    className="mt-1.5 flex items-center justify-between gap-2 px-0.5"
                    role={dictationErrorText ? "alert" : "status"}
                    aria-live="polite"
                  >
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                      {dictationErrorText
                        ? dictationErrorText
                        : dictationTranscribing
                        ? "Transcribing…"
                        : `Recording ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                    </p>
                    {dictationErrorText ? (
                      <button
                        type="button"
                        onClick={dismissDictationError}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                      >
                        Dismiss
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={cancelDictation}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {(showDraftInput || yourDraft.trim()) && (
              <div className="mt-2.5 relative">
                <div className="flex items-center justify-between mb-1 px-0.5">
                  <label
                    htmlFor="quick-your-draft"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#56483C" }}
                  >
                    Your draft to check
                  </label>
                  {!yourDraft.trim() && (
                    <button
                      type="button"
                      onClick={() => setShowDraftInput(false)}
                      className="cursor-pointer text-[11.5px] font-medium text-[#6B5E52]"
                      style={{ background: "none", border: "none", padding: 0 }}
                    >
                      Hide
                    </button>
                  )}
                </div>
                <div className="relative">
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
                    className="w-full resize-none outline-none overflow-hidden bg-[#FDFAF5] rounded-[12px] py-2 pl-3 pr-11 text-[14px] leading-[1.42] text-[#1A1208] placeholder:text-[rgba(26,18,8,0.38)] transition-[box-shadow] duration-150 focus:shadow-[0_0_0_1.5px_rgba(168,64,28,0.45)]"
                    style={{
                      minHeight: 54,
                      maxHeight: MAX_TEXTAREA_HEIGHT,
                      fontFamily: "'DM Sans', sans-serif",
                      boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 1px 2px rgba(26,18,8,0.03)",
                    }}
                  />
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
                    className="cursor-pointer absolute right-1.5 bottom-2 flex items-center justify-center transition-colors active:scale-95"
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      border: "none",
                      backgroundColor: dictationRecording && dictationTarget === "yourDraft" ? "#F5E8E0" : "transparent",
                      color: dictationRecording && dictationTarget === "yourDraft" ? "#A8401C" : "rgba(26,18,8,0.48)",
                      opacity: dictationBusy && dictationTarget !== "yourDraft" ? 0.35 : 1,
                    }}
                  >
                    {dictationRecording && dictationTarget === "yourDraft" ? (
                      <Square size={12} fill="#A8401C" color="#A8401C" />
                    ) : dictationTranscribing && dictationTarget === "yourDraft" ? (
                      <span className="w-3.5 h-3.5 rounded-full animate-spin" style={{ border: "2px solid rgba(200,82,42,0.2)", borderTopColor: "#C8522A" }} />
                    ) : (
                      <Mic size={16} strokeWidth={1.9} />
                    )}
                  </button>
                </div>
                {dictationTarget === "yourDraft" && (dictationRecording || dictationTranscribing || dictationErrorText) && (
                  <div
                    className="mt-1.5 flex items-center justify-between gap-2 px-0.5"
                    role={dictationErrorText ? "alert" : "status"}
                    aria-live="polite"
                  >
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: dictationErrorText ? "#A8401C" : "rgba(26,18,8,0.6)", margin: 0 }}>
                      {dictationErrorText
                        ? dictationErrorText
                        : dictationTranscribing
                        ? "Transcribing…"
                        : `Recording ${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")} · tap mic to stop`}
                    </p>
                    {dictationErrorText ? (
                      <button
                        type="button"
                        onClick={dismissDictationError}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                      >
                        Dismiss
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={cancelDictation}
                        className="cursor-pointer shrink-0"
                        style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52" }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="kai-quick-context mt-2.5 flex items-center gap-2">
              <label
                className="flex-1 flex items-center justify-between gap-2 rounded-[10px] bg-[#FDFAF5] px-3"
                style={{ height: 38, boxShadow: "0 0 0 1px rgba(26,18,8,0.09)" }}
              >
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 500, color: "#56483C" }}>
                  <span className="hidden min-[411px]:inline">Relationship</span>
                  <span className="min-[411px]:hidden">Stage</span>
                </span>
                <select
                  aria-label="Relationship stage"
                  className="h-full min-w-0 flex-1 cursor-pointer text-right bg-transparent outline-none"
                  style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}
                  value={context}
                  onChange={event => { setContext(event.target.value as ContextOption); haptics.light(); }}
                >
                  {contextOptions.map(opt => <option value={opt.value} key={opt.value}>
                    {opt.value === "complicated" ? "Complicated" : opt.label[0] + opt.label.slice(1).toLowerCase()}
                  </option>)}
                </select>
              </label>
              {!showDraftInput && !yourDraft.trim() && (
                <button
                  type="button"
                  onClick={() => setShowDraftInput(true)}
                  className="cursor-pointer shrink-0 px-3 rounded-[10px] transition-colors hover:bg-[#F5E8E0] active:scale-[0.98]"
                  style={{
                    height: 38,
                    backgroundColor: "#FDFAF5",
                    border: "none",
                    boxShadow: "0 0 0 1px rgba(168,64,28,0.22)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "#9E3B1A",
                  }}
                >
                  + Check draft
                </button>
              )}
            </div>

            <div
              className={canAnalyze && !keyboardInset ? "sticky z-30 mt-3 bg-[#F5EFE6] py-1.5" : "mt-3 py-1.5"}
              style={{ bottom: analyzeBarBottom }}
            >
              <div className="max-w-[440px] mx-auto">
                {showPromptCount && (
                  <p
                    role="status"
                    style={{
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 11.5,
                      color: promptTooLong ? "#A8401C" : "rgba(26,18,8,0.45)",
                      textAlign: "right",
                      marginBottom: 4,
                    }}
                  >
                    {promptChars.toLocaleString()} / {QUICK_PROMPT_LIMIT.toLocaleString()}
                    {promptTooLong ? " — shorten it a little" : " chars"}
                  </p>
                )}
                <button
                  onClick={() => void handleAnalyze()}
                  disabled={!canAnalyze}
                  className="w-full transition-all active:scale-[0.99]"
                  style={{
                    height: 42,
                    borderRadius: 11,
                    backgroundColor: !canAnalyze ? "#E8E0D4" : "#A8401C",
                    color: !canAnalyze ? "#716456" : "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 14,
                    fontWeight: 600,
                    border: "none",
                    cursor: !canAnalyze ? "not-allowed" : "pointer",
                    boxShadow: !canAnalyze ? "none" : "0 2px 10px rgba(168,64,28,0.24)",
                  }}
                >
                  Get replies
                </button>
              </div>
            </div>
          </div>
        ) : isLoading ? (
          <div className="px-3 mt-4 pb-[120px]">
            <div role="status" aria-live="polite" className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#56483C", margin: 0 }}>
                  {loadingLineForElapsed(loadingLines, loadingElapsed)}
                </p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.42)", marginTop: 2 }}>
                  {modelStatus && modelStatus.attempt > 1
                    ? `retrying · ${loadingElapsed}s`
                    : `${modelStatus?.effort === "max" ? "deep read" : "thinking"} · ${loadingElapsed}s`}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCancelAnalysis}
                className="cursor-pointer shrink-0"
                style={{
                  height: 32,
                  padding: "0 12px",
                  border: "1px solid rgba(26,18,8,0.14)",
                  borderRadius: 9,
                  backgroundColor: "#FDFAF5",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12,
                  fontWeight: 600,
                  color: "#56483C",
                }}
              >
                Cancel
              </button>
            </div>
            <div className="flex gap-1.5 mt-4 overflow-hidden">
              <Skeleton className="h-7 w-20" style={{ borderRadius: 8 }} />
              <Skeleton className="h-7 w-16" style={{ borderRadius: 8 }} />
              <Skeleton className="h-7 w-18" style={{ borderRadius: 8 }} />
            </div>
            <div className="mt-3">
              <Skeleton className="h-2.5 w-32 mb-2.5" />
              <div className="flex justify-end">
                <Skeleton className="h-8 w-3/4 mb-1.5" style={{ borderRadius: 11 }} />
              </div>
              <div className="flex justify-end">
                <Skeleton className="h-8 w-2/3" style={{ borderRadius: 11 }} />
              </div>
            </div>
          </div>
        ) : (
          <div className="px-3 pb-5" ref={resultsTopRef}>
            {showWaitBanner && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                className="mt-2 relative flex items-start gap-2.5 px-3 py-2.5"
                style={{ backgroundColor: "#FEF3E2", borderRadius: 12, boxShadow: "0 0 0 1px rgba(212,168,83,0.28)" }}
              >
                <Clock size={15} strokeWidth={1.9} color="#B8860B" style={{ marginTop: 2, flexShrink: 0 }} />
                <div className="flex-1 pr-6">
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 700, letterSpacing: "0.08em", color: "#7A5400", textTransform: "uppercase", margin: 0 }}>
                    Don't reply yet
                  </p>
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.74)", lineHeight: 1.45, marginTop: 2 }}>
                    {waitMessage || "Give it a beat before sending — read below first."}
                  </p>
                </div>
                <button
                  onClick={() => setWaitDismissed(true)}
                  aria-label="Dismiss this reminder"
                  className="cursor-pointer absolute top-1 right-1"
                  style={{ width: 32, height: 32, borderRadius: 8, background: "none", border: "none", display: "flex", alignItems: "center", justifyContent: "center", color: "rgba(122,90,8,0.8)" }}
                >
                  <X size={14} strokeWidth={2.2} />
                </button>
              </motion.div>
            )}

            {isDegraded && (
              <div className="mt-2 px-3 py-2 flex items-center justify-between gap-2.5" style={{ backgroundColor: "#F5E8E0", borderRadius: 11 }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", lineHeight: 1.4, margin: 0 }}>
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
                    height: 30,
                    padding: "0 10px",
                    borderRadius: 8,
                    border: "1px solid rgba(168,64,28,0.25)",
                    backgroundColor: "#FDFAF5",
                    color: "#A8401C",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  Retry
                </button>
              </div>
            )}

            {saveState && (
              <div
                className="mt-1.5 flex items-center justify-between gap-2 px-1"
                role={saveState.status === "failed" ? "alert" : "status"}
                aria-live="polite"
              >
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: saveState.status === "failed" ? "#A8401C" : "#6B5E52", lineHeight: 1.35, margin: 0 }}>
                  {saveState.status === "saving"
                    ? "Saving to History…"
                    : saveState.status === "saved"
                    ? saveState.note || "Saved to History"
                    : saveState.status === "queued"
                    ? saveState.note || "Saved locally · will sync when online"
                    : saveState.note}
                </p>
                {authUser?.uid && saveState.status === "saved" && (
                  <button
                    type="button"
                    onClick={() => navigate("/history")}
                    className="shrink-0 cursor-pointer"
                    style={{
                      padding: "2px 4px",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: "#A8401C",
                      background: "none",
                      border: "none",
                    }}
                  >
                    History ↗
                  </button>
                )}
              </div>
            )}

            {readSummary && (
              <div className="mt-2">
                <FriendSummaryCard
                  summary={readSummary}
                  shouldWait={Boolean(result?.shouldWait)}
                  extractedUnrepliedMessages={result?.extractedUnrepliedMessages ?? []}
                />
              </div>
            )}

            {availableTones.length > 1 && <div
              className="sticky z-20 -mx-3 px-3 pt-1 pb-0.5"
              style={{ top: "env(safe-area-inset-top, 0px)", backgroundColor: "#F5EFE6" }}
            >
              <ToneRail
                toneOptions={availableTones}
                activeTone={activeTone}
                onSelectTone={(key) => {
                  setActiveTone(key);
                  haptics.light();
                }}
              />
            </div>}

            {selectedOption && <ReplyHeroCard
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
            />}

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

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction("edit")}
                className="cursor-pointer inline-flex items-center justify-center gap-1.5 active:scale-[0.98]"
                style={{
                  flex: 1,
                  height: 36,
                  borderRadius: 10,
                  border: "none",
                  boxShadow: "0 0 0 1px rgba(26,18,8,0.1)",
                  backgroundColor: "#FDFAF5",
                  color: "rgba(26,18,8,0.72)",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                <Pencil size={12} strokeWidth={2} />
                Edit input
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction("redo")}
                className="cursor-pointer active:scale-[0.98]"
                style={{
                  flex: 1,
                  height: 36,
                  borderRadius: 10,
                  border: "none",
                  boxShadow: "0 0 0 1px rgba(168,64,28,0.24)",
                  backgroundColor: "#FDFAF5",
                  color: "#A8401C",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                Start over
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                const topReplies = Object.values(result.suggestions || {})
                  .flat()
                  .map((opt: any) => (Array.isArray(opt?.bubbles) ? opt.bubbles.map((b: any) => b?.text).filter(Boolean).join("\n") : opt?.text || ""))
                  .filter(Boolean)
                  .slice(0, 4);
                navigate("/chat", {
                  state: {
                    seedFromQuick: {
                      headline: theirMessage?.trim()?.slice(0, 120) || "Quick scan",
                      summary: result.summary || result.vibeCheck || "",
                      suggestions: topReplies,
                    },
                  },
                });
              }}
              className="cursor-pointer mt-2 w-full active:scale-[0.99] transition-opacity hover:opacity-95"
              style={{
                height: 38,
                borderRadius: 10,
                border: "none",
                backgroundColor: "#1A1208",
                color: "#FDFAF5",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Talk it through with Kai →
            </button>

          </div>
        )}

        {confirmAction && (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center px-4"
            style={{ backgroundColor: "rgba(26,18,8,0.45)" }}
            onClick={() => setConfirmAction(null)}
          >
            <div
              className="w-full max-w-[360px]"
              style={{
                backgroundColor: "#FDFAF5",
                borderRadius: 16,
                padding: 18,
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 16px 48px rgba(26,18,8,0.2)",
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <p
                style={{
                  fontFamily: "'Cormorant Garamond', Georgia, serif",
                  fontSize: 24,
                  fontWeight: 700,
                  fontStyle: "italic",
                  color: "#1A1208",
                  lineHeight: 1.15,
                  margin: 0,
                }}
              >
                {confirmAction === "redo" ? "Start over?" : "Back to input?"}
              </p>
              <p
                style={{
                  marginTop: 6,
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13.5,
                  color: "rgba(26,18,8,0.62)",
                  lineHeight: 1.48,
                }}
              >
                {confirmAction === "redo"
                  ? "This clears your message, direction, draft and screenshots. Anything saved in History stays put."
                  : "Your replies stay open while you edit — tap Results to return."}
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  onClick={() => setConfirmAction(null)}
                  className="flex-1 cursor-pointer"
                  style={{
                    height: 38,
                    borderRadius: 10,
                    border: "1px solid rgba(26,18,8,0.12)",
                    backgroundColor: "transparent",
                    color: "rgba(26,18,8,0.7)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                  }}
                >
                  Keep replies
                </button>
                <button
                  onClick={handleConfirmAction}
                  className="flex-1 cursor-pointer"
                  style={{
                    height: 38,
                    borderRadius: 10,
                    border: "none",
                    backgroundColor: "#A8401C",
                    color: "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {confirmAction === "redo" ? "Start over" : "Back to input"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}








