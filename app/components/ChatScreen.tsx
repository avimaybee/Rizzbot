import { suggestsReplies, pendingDraftIntent, editingSelection } from "../utils/replyIntent";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { ArrowDown, Brain, ImagePlus, Lock, Menu, NotebookPen, SquarePen, X, Zap } from "lucide-react";
import { useAppContext } from "../app-context";
import {
  abortTurn,
  createThread,
  deleteThread,
  getThread,
  learnVoiceSamples,
  listThreads,
  newThreadId,
  newTurnId,
  recordThreadSent,
  renameThread,
  rewindThread,
  updateThreadNote,
  uploadChatImages,
  type ChatThreadSummary,
  type ChatRef,
  type ReplyQuote,
} from "../../services/chatApi";
import { reconcileTurn, resumeChatTurn, sendChatTurn, type SendTurnInput, type StreamCallbacks } from "../../services/chatStream";
import {
  clearCachedThread,
  readCachedThread,
  readCachedThreads,
  writeCachedThread,
  writeCachedThreads,
} from "../../services/chatCache";
import { triggerPassiveVoiceLearning } from "../../services/voiceLearningService";
import { ChatComposer, type ComposerAttachment } from "./chat/ChatComposer";
import { ThreadDrawer } from "./chat/ThreadDrawer";
import { useToast } from "./ui/Toast";
import { haptics } from "../utils/haptics";
import {
  type BackgroundNotice,
  type LeaveConfirmState,
  type QuickSeedState,
  type RefineSelection,
  type UiTurn,
  backgroundFailureText,
  completeBubbleText,
  formatQuickSeedDraft,
  humanStatusLabel,
  normalizeWireTurns,
  splitAssistantBubbles,
  statusWhisperFor,
} from "./chat/chatHelpers";
import { ChatTurnRow } from "./chat/ChatTurnRow";
import { AssistantBubbles, TypingDots } from "./chat/AssistantBubbles";
import {
  DesktopThreadList,
  ThreadOverflowMenu,
  useIsDesktop,
} from "./chat/DesktopSidebarControls";
import { ChatLightboxModal, LeaveIncognitoModal, ThreadContextModal } from "./chat/ChatModals";
import { useSharedScreenshots } from "./chat/useSharedScreenshots";

interface ChatScreenProps {
  incognito?: boolean;
}

export function ChatScreen({ incognito }: ChatScreenProps) {
  const { threadId: routeThreadId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { authUser, signOut, appSettings, applyLearnedProfile } = useAppContext();
  const { toast } = useToast();
  const isIncognito = Boolean(incognito);

  // Paint the last-known threads/transcript immediately on this device, then
  // revalidate from the server below. Incognito never reads or writes chat cache.
  const cacheUid = !isIncognito && authUser?.uid ? authUser.uid : "";
  const bootCacheRef = useRef<{
    threads: ReturnType<typeof readCachedThreads>;
    thread: ReturnType<typeof readCachedThread>;
  } | null>(null);
  if (bootCacheRef.current === null) {
    bootCacheRef.current = {
      threads: cacheUid ? readCachedThreads(cacheUid) : null,
      thread: cacheUid && routeThreadId ? readCachedThread(cacheUid, routeThreadId) : null,
    };
  }
  const bootCache = bootCacheRef.current;

  const [threads, setThreads] = useState<ChatThreadSummary[]>(() => bootCache.threads?.threads ?? []);
  const [threadsCursor, setThreadsCursor] = useState<string | null>(() => bootCache.threads?.nextCursor ?? null);
  const [threadsLoading, setThreadsLoading] = useState(() => !incognito && !bootCache.threads);
  const [threadsLoaded, setThreadsLoaded] = useState(() => Boolean(bootCache.threads));
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeThread, setActiveThread] = useState<ChatThreadSummary | null>(() => bootCache.thread?.thread ?? null);
  const [turns, setTurns] = useState<UiTurn[]>(() => normalizeWireTurns(bootCache.thread?.turns));
  const [turnsCursor, setTurnsCursor] = useState<string | null>(() => bootCache.thread?.nextCursor ?? null);
  const [loadingThread, setLoadingThread] = useState(false);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const [threadReload, setThreadReload] = useState(0);
  const olderLoadRef = useRef<symbol | null>(null);
  const olderAnchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const [historyReady, setHistoryReady] = useState(false);
  const threadsInFlightRef = useRef(false);
  const threadsErrorCursorRef = useRef<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [incognitoEpoch, setIncognitoEpoch] = useState(0);

  const draftBucketKey = isIncognito ? `__incognito__:${incognitoEpoch}` : routeThreadId || "__new__";
  const draftsByThreadRef = useRef<Record<string, string>>({});
  const attachmentsByThreadRef = useRef<Record<string, ComposerAttachment[]>>({});
  const [draft, setDraftState] = useState("");
  const setDraft = useCallback((value: string) => {
    draftsByThreadRef.current[draftBucketKey] = value;
    setDraftState(value);
  }, [draftBucketKey]);

  const [attachments, setAttachmentsState] = useState<ComposerAttachment[]>([]);
  const setAttachments = useCallback((value: ComposerAttachment[]) => {
    attachmentsByThreadRef.current[draftBucketKey] = value;
    setAttachmentsState(value);
  }, [draftBucketKey]);
  const [preparing, setPreparing] = useState(false);
  const [skippedNote, setSkippedNote] = useState<string | null>(null);
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null);
  const [backgroundNotice, setBackgroundNotice] = useState<BackgroundNotice | null>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [refine, setRefine] = useState<RefineSelection | null>(null);
  const [quoteReply, setQuoteReply] = useState<ReplyQuote | null>(null);
  const applyQuoteReply = useCallback((quote: ReplyQuote | null) => {
    setQuoteReply(quote);
    if (quote) setRefine(null);
  }, []);
  const applyRefine = useCallback((next: RefineSelection | null) => {
    setRefine(next);
    if (next) setQuoteReply(null);
  }, []);
  const [restorePrompt, setRestorePrompt] = useState<UiTurn | null>(null);
  const [editingTurnKey, setEditingTurnKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editingBusy, setEditingBusy] = useState(false);
  const [copiedUserKey, setCopiedUserKey] = useState<string | null>(null);
  const [editingThreadNote, setEditingThreadNote] = useState(false);
  const [threadNoteDraft, setThreadNoteDraft] = useState("");
  const [threadNoteInitial, setThreadNoteInitial] = useState("");
  const [threadNoteError, setThreadNoteError] = useState<string | null>(null);
  const [threadNoteBusy, setThreadNoteBusy] = useState(false);
  const [draftCancelError, setDraftCancelError] = useState<{ key: string; message: string } | null>(null);
  const [draftCancelBusyKey, setDraftCancelBusyKey] = useState<string | null>(null);
  const cancelDraftBusyRef = useRef<string | null>(null);

  const [sending, setSending] = useState(false);
  const [waitingSeconds, setWaitingSeconds] = useState(0);
  const [pendingText, setPendingText] = useState("");
  const [pendingStatusCode, setPendingStatusCode] = useState("");
  const [pendingTurnId, setPendingTurnId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<{ id: number; text: string }>({ id: 0, text: "" });
  const announceIdRef = useRef(0);
  const setAnnounce = useCallback((text: string) => {
    announceIdRef.current += 1;
    setAnnouncement({ id: announceIdRef.current, text });
  }, []);
  const [showJump, setShowJump] = useState(false);
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const [leaveConfirm, setLeaveConfirm] = useState<LeaveConfirmState | null>(null);
  const [lightbox, setLightbox] = useState<{ keys: string[]; idx: number } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  const dragDepthRef = useRef(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const backgroundStreamsRef = useRef(new Map<string, AbortController>());
  const resumeRef = useRef<{ key: string; controller: AbortController } | null>(null);
  const viewAliveRef = useRef(true);
  const activeSendInfoRef = useRef<{ threadId?: string; turnId: string; isIncognito: boolean } | null>(null);
  const liveReplyKeysRef = useRef<Set<string>>(new Set());
  const streamedTextRef = useRef("");
  const pendingKeysRef = useRef(new Set<string>());
  const draftAnnounceRef = useRef<Set<string>>(new Set());
  const lastVoiceLearnRef = useRef<number>(0);
  const candidateIds = useRef<{ threadId: string; turnId: string } | null>(null);
  const routeUidRef = useRef<string | null>(null);
  // Prevents navigate(`/chat/${tid}`) after sending the first turn from refetching D1 and wiping the live reply (StrictMode-safe)
  const createdInViewRef = useRef<string | null>(null);
  // Keep the composer instance mounted across `/chat` -> newly created thread so the mobile keyboard stays open.
  const composerKey = !isIncognito && routeThreadId && createdInViewRef.current === routeThreadId ? "__new__" : draftBucketKey;
  const latestTitlesRef = useRef<Record<string, string>>({});
  const manualTitlesRef = useRef<Record<string, string>>({});
  const knownTitlesRef = useRef<Record<string, string>>({});
  if (activeThread?.title) knownTitlesRef.current[activeThread.id] = activeThread.title;
  for (const th of threads) knownTitlesRef.current[th.id] = th.title;
  for (const [tid, title] of Object.entries(latestTitlesRef.current)) knownTitlesRef.current[tid] = title;
  const resolveThreadTitle = (tid: string | null | undefined): string => {
    if (!tid) return isIncognito ? "Incognito chat" : "Chat";
    return knownTitlesRef.current[tid] || latestTitlesRef.current[tid] || manualTitlesRef.current[tid] || "Saved chat";
  };
  const activeThreadId = activeThread?.id || (!isIncognito ? routeThreadId || null : null);
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = activeThreadId;
  const isDesktop = useIsDesktop();
  const prefersReducedMotion = useReducedMotion();

  const incognitoSession = useRef(`inc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);

  const hasContent = turns.length > 0 || draft.trim().length > 0 || attachments.length > 0 || sending;

  // Blocks Quick, drawer footer, system Back, and any other router navigation while incognito has content.
  const incognitoBlocker = useBlocker(
    ({ nextLocation }) => isIncognito && hasContent && nextLocation.pathname !== "/chat/incognito"
  );

  const applyThreadTitle = useCallback((tid: string, nextTitle: string, opts?: { manual?: boolean }) => {
    const clean = nextTitle.trim();
    if (!clean) return;
    if (opts?.manual) {
      manualTitlesRef.current[tid] = clean;
    } else if (manualTitlesRef.current[tid]) {
      // Never let a stale/late auto-title replace a title the user renamed this session.
      return;
    }
    latestTitlesRef.current[tid] = clean;
    setActiveThread((a) => (a && a.id === tid ? { ...a, title: clean } : a));
    setThreads((p) => p.map((th) => (th.id === tid ? { ...th, title: clean } : th)));
  }, []);

  const pickerRef = useRef<HTMLInputElement>(null);
  const draftRunning = turns.some((turn) => turn.status === "drafting");
  const pendingTurnForStatus = pendingTurnId ? turns.find((turn) => turn.localKey === pendingTurnId || turn.id === pendingTurnId) : undefined;
  const pendingDisplayTextForStatus = pendingTurnForStatus ? (pendingText || pendingTurnForStatus.assistantText) : pendingText;
  const pendingHasCompleteBubble = Boolean(completeBubbleText(pendingDisplayTextForStatus));
  useEffect(() => {
    setWaitingSeconds(0);
    if (!sending || pendingHasCompleteBubble) return;
    const started = Date.now();
    const timer = window.setInterval(() => setWaitingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [sending, pendingTurnId, pendingHasCompleteBubble]);

  // Load thread list (regular only)
  const loadThreads = useCallback(async (cursor?: string | null) => {
    if (isIncognito || !authUser) {
      setThreadsLoading(false);
      setThreadsLoaded(true);
      return;
    }
    if (threadsInFlightRef.current) return;
    threadsInFlightRef.current = true;
    const showLoading = !cursor && threadsRef.current.length === 0;
    if (cursor || showLoading) setThreadsLoading(true);
    setThreadsError(null);
    try {
      const res = await listThreads(cursor || undefined);
      const patched = res.threads.map((th) => {
        const manual = manualTitlesRef.current[th.id];
        if (manual) return { ...th, title: manual };
        const fresher = latestTitlesRef.current[th.id];
        return fresher && th.title === "New chat" ? { ...th, title: fresher } : th;
      });
      setThreads((prev) => {
        if (!cursor) return patched;
        const seen = new Set(prev.map((th) => th.id));
        return [...prev, ...patched.filter((th) => !seen.has(th.id))];
      });
      setThreadsCursor(res.nextCursor || null);
      setThreadsError(null);
      threadsErrorCursorRef.current = null;
    } catch {
      threadsErrorCursorRef.current = cursor || null;
      if (cursor || showLoading) {
        setThreadsError(cursor ? "Couldn’t load older chats. Try again." : "Couldn’t load chats. Try again.");
      }
      // A silent background refresh failure keeps the cached list on screen.
    } finally {
      threadsInFlightRef.current = false;
      setThreadsLoading(false);
      setThreadsLoaded(true);
    }
  }, [isIncognito, authUser]);

  useEffect(() => {
    if (isIncognito || !authUser) {
      setThreadsLoading(false);
      setThreadsLoaded(true);
      return;
    }
    void loadThreads(null);
  }, [isIncognito, authUser, loadThreads]);

  useEffect(() => {
    if (isIncognito || !cacheUid || !threadsLoaded) return;
    writeCachedThreads(cacheUid, { threads, nextCursor: threadsCursor });
  }, [isIncognito, cacheUid, threads, threadsCursor, threadsLoaded]);

  // Restore unfinished draft/attachments per thread + auto-focus on desktop thread open.
  // Layout effect so thread switches never paint the previous thread's composer content.
  useLayoutEffect(() => {
    setDraftState(draftsByThreadRef.current[draftBucketKey] || "");
    setAttachmentsState(attachmentsByThreadRef.current[draftBucketKey] || []);
    setQuoteReply(null);
    setRefine(null);
    setRestorePrompt(null);
    setBackgroundNotice(null);
    setEditingTurnKey(null);
    setEditError(null);
    setEditingBusy(false);
    setEditingThreadNote(false);
    setThreadNoteError(null);
    setThreadNoteBusy(false);
    if (typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [draftBucketKey]);

  // Claim screenshots (and optional text) shared directly from Android's Share Sheet.
  useSharedScreenshots({
    disabled: Boolean(isIncognito || routeThreadId),
    onFiles: (files) => setDroppedFiles(files),
    onText: (sharedText) => {
      if (!sharedText.trim()) return;
      setDraft(draft ? `${draft}\n${sharedText}` : sharedText);
    },
    onError: (msg) => setSkippedNote(msg),
  });

  // Hand off Quick Mode / Quick Archive context into a fresh Chat draft when requested.
  useEffect(() => {
    if (isIncognito || routeThreadId) return;
    const state = location.state as { seedFromQuick?: QuickSeedState } | null;
    if (!state?.seedFromQuick) return;
    const seeded = formatQuickSeedDraft(state.seedFromQuick);
    if (seeded) {
      setDraft(seeded);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
    navigate("/chat", { replace: true, state: null });
  }, [isIncognito, routeThreadId, location.state, setDraft, navigate]);

  // Press `/` on desktop (when not typing in a field) to focus composer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      e.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Load active thread transcript
  useEffect(() => {
    // Keep the first send alive when its new thread receives a URL.
    if (!isIncognito && routeThreadId && createdInViewRef.current === routeThreadId) {
      setLoadingThread(false);
      return;
    }
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    activeSendInfoRef.current = null;
    streamedTextRef.current = "";
    olderLoadRef.current = null;
    olderAnchor.current = null;
    setHistoryReady(false);
    setOlderError(null);
    setLoadingOlder(false);
    setPreparing(false);
    setPendingText("");
    setPendingStatusCode("");
    setPendingTurnId(null);
    setPendingNewCount(0);
    setShowJump(false);
    setEditError(null);
    setEditingBusy(false);
    setDraftCancelError(null);
    setDraftCancelBusyKey(null);
    cancelDraftBusyRef.current = null;
    setRestorePrompt(null);
    setBackgroundNotice(null);
    setAttachmentNotice(null);
    setSending(false);
    setRefine(null);
    setSkippedNote(null);
    setMemoryNotice(null);
    followRef.current = true;
    pendingKeysRef.current.clear();
    liveReplyKeysRef.current.clear();
    if (isIncognito) {
      createdInViewRef.current = null;
      setActiveThread(null);
      setTurns([]);
      setThreadError(null);
      setLoadingThread(false);
      return;
    }
    const tid = routeThreadId;
    if (!tid) {
      createdInViewRef.current = null;
      setActiveThread(null);
      setTurns([]);
      setTurnsCursor(null);
      setThreadError(null);
      setLoadingThread(false);
      candidateIds.current = null;
      return;
    }
    createdInViewRef.current = null;
    if (!authUser) return;
    let alive = true;
    const uid = authUser.uid;
    const cached = !isIncognito && uid ? readCachedThread(uid, tid) : null;
    const manualAtLoad = manualTitlesRef.current[tid];
    if (cached) {
      setActiveThread(manualAtLoad && cached.thread.title !== manualAtLoad ? { ...cached.thread, title: manualAtLoad } : cached.thread);
      setTurns(normalizeWireTurns(cached.turns));
      setTurnsCursor(cached.nextCursor);
      setThreadError(null);
      setLoadingThread(false);
    } else {
      setActiveThread(null);
      setTurns([]);
      setTurnsCursor(null);
      setThreadError(null);
      setLoadingThread(true);
    }
    getThread(tid)
      .then((res) => {
        if (!alive) return;
        const manual = manualTitlesRef.current[tid];
        setActiveThread(manual && res.thread.title !== manual ? { ...res.thread, title: manual } : res.thread);
        setTurns(normalizeWireTurns(res.turns));
        setTurnsCursor(res.nextCursor || null);
        setThreadError(null);
        if (followRef.current) requestAnimationFrame(() => scrollToBottom(false));
      })
      .catch((e: any) => {
        if (!alive) return;
        if (e?.message === "not_found") {
          if (!isIncognito && uid) clearCachedThread(uid, tid);
          setThreadError("This chat isn’t available.");
          setActiveThread(null);
          setTurns([]);
          setTurnsCursor(null);
        } else if (!cached) {
          setThreadError("Couldn’t load this chat.");
        }
        // With cached content, a transient refresh failure keeps the transcript visible.
      })
      .finally(() => { if (alive) { setLoadingThread(false); setHistoryReady(true); } });
    return () => { alive = false; };
  }, [isIncognito, routeThreadId, authUser, threadReload]);

  useEffect(() => {
    if (isIncognito || !cacheUid || !routeThreadId || !activeThread || activeThread.id !== routeThreadId) return;
    if (loadingThread) return;
    if (turns.some((turn) => turn.status === "pending" || turn.status === "drafting")) return;
    const recent = turns.slice(-30);
    const oldest = recent[0];
    writeCachedThread(cacheUid, routeThreadId, {
      thread: activeThread,
      turns: recent,
      nextCursor: turns.length > recent.length && oldest?.createdAt ? oldest.createdAt + "|" + oldest.id : turnsCursor,
    });
  }, [isIncognito, cacheUid, routeThreadId, activeThread, turns, turnsCursor, loadingThread]);

  useEffect(() => {
    viewAliveRef.current = true;
    return () => {
      viewAliveRef.current = false;
      turnAbortRef.current?.abort();
      turnAbortRef.current = null;
      activeSendInfoRef.current = null;
      streamedTextRef.current = "";
      if (isIncognito) for (const controller of backgroundStreamsRef.current.values()) controller.abort();
    };
  }, [isIncognito]);

  // Clear incognito on unmount
  useEffect(() => () => {
    if (isIncognito) {
      setTurns([]);
      setDraft("");
      setAttachments([]);
    }
  }, [isIncognito]);

  // Discard guard for reload/close while incognito holds content
  useEffect(() => {
    if (!isIncognito || !hasContent) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", onBefore);
    return () => window.removeEventListener("beforeunload", onBefore);
  }, [isIncognito, hasContent]);

  // Chat is a fixed-height app shell: lock document scrolling so the page itself
  // can never be dragged past the composer or bounce the whole viewport.
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevOverscroll = body.style.overscrollBehavior;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";
    return () => {
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.overscrollBehavior = prevOverscroll;
    };
  }, []);

  // Track route uid to disregard late incognito events
  useEffect(() => {
    routeUidRef.current = `${isIncognito ? "inc" : routeThreadId || "new"}:${authUser?.uid || ""}`;
  }, [isIncognito, routeThreadId, authUser?.uid]);

  // Lightbox keyboard controls (Escape closes, arrows browse) while open.
  const lightboxOpen = lightbox !== null;
  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setLightbox(null);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setLightbox((cur) => (cur && cur.idx < cur.keys.length - 1 ? { ...cur, idx: cur.idx + 1 } : cur));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setLightbox((cur) => (cur && cur.idx > 0 ? { ...cur, idx: cur.idx - 1 } : cur));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen]);

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    } catch { el.scrollTop = el.scrollHeight; }
    followRef.current = true;
    setShowJump(false);
    setPendingNewCount(0);
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    followRef.current = nearBottom;
    if (!nearBottom && el.scrollTop < 480 && !olderError) void loadOlderMessages();
    if (nearBottom) setPendingNewCount(0);
    setShowJump(!nearBottom && turns.length > 0 && !loadingThread && !threadError);
  };

  useEffect(() => {
    if (followRef.current) {
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el && followRef.current) el.scrollTop = el.scrollHeight;
      });
    }
  }, [turns, pendingText, sending]);

  // Keep the conversation pinned when the composer grows/shrinks (draft, attachments, quote/refine, keyboard).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      if (loadingThread || threadError) return;
      if (followRef.current) {
        el.scrollTop = el.scrollHeight;
        setShowJump(false);
        setPendingNewCount(0);
        return;
      }
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      if (nearBottom) {
        followRef.current = true;
        setShowJump(false);
        setPendingNewCount(0);
      } else {
        setShowJump(turns.length > 0);
      }
    };
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loadingThread, threadError, turns.length]);

  // Count completed replies that arrive while the user is scrolled up.
  useEffect(() => {
    const completed = turns.filter(t => t.status === "complete" && pendingKeysRef.current.has(t.localKey));
    pendingKeysRef.current = new Set(turns.filter(t => t.status === "pending" || t.status === "drafting").map(t => t.localKey));
    if (completed.length && !followRef.current && !loadingThread && !threadError) {
      setPendingNewCount(count => count + completed.length);
      setShowJump(true);
    }
  }, [turns, loadingThread, threadError]);

  const resetIncognitoSession = () => {
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    activeSendInfoRef.current = null;
    streamedTextRef.current = "";
    for (const controller of backgroundStreamsRef.current.values()) controller.abort();
    backgroundStreamsRef.current.clear();
    candidateIds.current = null;
    liveReplyKeysRef.current.clear();
    incognitoSession.current = `inc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    followRef.current = true;
    pendingKeysRef.current.clear();
    setTurns([]);
    setDraft("");
    setAttachments([]);
    delete draftsByThreadRef.current[draftBucketKey];
    delete attachmentsByThreadRef.current[draftBucketKey];
    setQuoteReply(null);
    setRefine(null);
    setRestorePrompt(null);
    setSkippedNote(null);
    setPreparing(false);
    setSending(false);
    setWaitingSeconds(0);
    setPendingText("");
    setPendingStatusCode("");
    setPendingTurnId(null);
    setShowJump(false);
    setPendingNewCount(0);
    setEditingTurnKey(null);
    setEditingDraft("");
    setEditError(null);
    setEditingBusy(false);
    setEditingThreadNote(false);
    setThreadNoteError(null);
    setThreadNoteBusy(false);
    setOlderError(null);
    setDraftCancelError(null);
    setDraftCancelBusyKey(null);
    cancelDraftBusyRef.current = null;
    setMemoryNotice(null);
    setBackgroundNotice(null);
    setAttachmentNotice(null);
    setAnnounce("Started a new incognito chat.");
    setIncognitoEpoch((epoch) => epoch + 1);
  };

  const notifyUnavailableAttachments = (turn: any) => {
    const count = Number(turn?.attachmentsUnavailable || 0);
    if (!Number.isFinite(count) || count <= 0) return;
    setAttachmentNotice(`${count} screenshot${count === 1 ? "" : "s"} couldn’t be loaded and ${count === 1 ? "was" : "were"} skipped.`);
  };

  const streamTurn = async (input: SendTurnInput, callbacks: StreamCallbacks) => {
    const controller = turnAbortRef.current;
    const localKey = input.turnId;
    if (!controller || !localKey) return;
    liveReplyKeysRef.current.add(localKey);
    backgroundStreamsRef.current.set(localKey, controller);
    const ownsStream = () => backgroundStreamsRef.current.get(localKey) === controller;
    const route = routeUidRef.current;
    const visible = () => viewAliveRef.current && (input.mode === "incognito" ? routeUidRef.current === route : activeThreadIdRef.current === input.threadId);
    let background = false;
    let text = "";
    const backgroundError = (code: string, message: string) => {
      if (!ownsStream()) return;
      backgroundStreamsRef.current.delete(localKey);
      if (!viewAliveRef.current) return;
      const failureText = backgroundFailureText(code, message);
      if (visible()) {
        setTurns((previous) => previous.map((turn) => turn.localKey === localKey ? { ...turn, status: "draft_failed", assistantText: text || turn.assistantText, failedCode: code, failedMessage: failureText } : turn));
        setAnnounce(failureText);
      } else if (code !== "aborted") {
        const tid = input.threadId || null;
        const title = resolveThreadTitle(tid);
        setBackgroundNotice({ threadId: tid, title, text: failureText, kind: "error" });
        setAnnounce(`${title}: ${failureText}`);
      }
    };
    try {
      await sendChatTurn(input, {
        ...callbacks,
        onAccepted: (id) => { if (ownsStream() && turnAbortRef.current === controller) callbacks.onAccepted?.(id); },
        onDraftPreview: (previewCard) => {
          if (!background || !ownsStream() || !visible()) return;
          setTurns(previous => previous.map(t => t.localKey === localKey && t.status === "drafting" ? { ...t, previewCard } : t));
        },
        onDraftStarted: (turn, reconnecting) => {
          if (!ownsStream()) return;
          notifyUnavailableAttachments(turn);
          background = true;
          text = turn.assistantText || text;
          if (reconnecting) backgroundStreamsRef.current.delete(localKey);
          else backgroundStreamsRef.current.set(localKey, controller);
          if (turnAbortRef.current === controller) {
            turnAbortRef.current = null;
            activeSendInfoRef.current = null;
            setSending(false);
            setPreparing(false);
            setPendingText("");
            setPendingTurnId(null);
            setPendingStatusCode("");
            streamedTextRef.current = "";
          }
          if (!visible()) return;
          setTurns((previous) => previous.map((existing) => existing.localKey === localKey ? { ...existing, assistantText: text, status: "drafting", previewCard: undefined, draftStartedAt: Date.now() } : existing));
          setAnnounce("Options are generating. You can keep chatting.");
          if (input.mode === "regular") void loadThreads(null);
        },
        onStatus: (code, message) => { if (!background && ownsStream() && turnAbortRef.current === controller) callbacks.onStatus?.(code, message); },
        onSources: (sources) => {
          if (!ownsStream()) return;
          if (!background && turnAbortRef.current === controller) callbacks.onSources?.(sources);
        },
        onDelta: (delta) => {
          if (!ownsStream()) return;
          text += delta;
          if (!background) { if (turnAbortRef.current === controller) callbacks.onDelta?.(delta); return; }
          if (visible()) setTurns((previous) => previous.map((turn) => turn.localKey === localKey ? { ...turn, assistantText: text } : turn));
        },
        onDone: (turn, title) => {
          if (!ownsStream()) return;
          if (!background) { if (turnAbortRef.current === controller) callbacks.onDone?.(turn, title); return; }
          backgroundStreamsRef.current.delete(localKey);
          if (!viewAliveRef.current) return;
          notifyUnavailableAttachments(turn);
          if (title && input.threadId) applyThreadTitle(input.threadId, title);
          if (turn.memoryNotice) setMemoryNotice(turn.memoryNotice);
          if (visible()) {
            setTurns((previous) => previous.map((existing) => existing.localKey === localKey ? { ...existing, ...turn, assistantText: turn.assistantText || text || existing.assistantText, localKey, status: "complete", pendingUpload: undefined, failedCode: undefined, failedMessage: undefined } : existing));
            setAnnounce(turn.card ? "Your options are ready" : "Kai replied");
            haptics.success();
          } else {
            const tid = input.threadId || null;
            const noticeTitle = resolveThreadTitle(tid);
            setBackgroundNotice({ threadId: tid, title: noticeTitle, text: turn.card ? "Your options are ready." : "Kai replied.", kind: "ready" });
            setAnnounce(`${noticeTitle}: Your options are ready.`);
            haptics.success();
          }
          if (input.mode === "regular") void loadThreads(null);
        },
        onError: (code, message) => {
          if (background) backgroundError(code, message);
          else if (ownsStream() && turnAbortRef.current === controller) callbacks.onError?.(code, message);
        },
      });
    } catch (error) {
      if (!background) throw error;
      backgroundError(controller.signal.aborted ? "aborted" : "interrupted", controller.signal.aborted ? "Stopped generating options." : "Connection interrupted. Retry your options.");
    } finally {
      if (ownsStream()) backgroundStreamsRef.current.delete(localKey);
    }
  };

  const executeSend = async (params?: {
    overrideText?: string;
    overrideAttachments?: ComposerAttachment[];
    preservedKeys?: string[];
    overrideQuote?: ReplyQuote | null;
    overrideThreadId?: string;
    priorTurns?: UiTurn[];
    overrideTurnKey?: string;
    overrideRefine?: ChatRef;
    retryAction?: "draft" | "refine";
    clearComposer?: boolean;
  }) => {
    if (sending || preparing || activeSendInfoRef.current || turns.some((turn) => turn.status === "pending") || loadingThread || threadError) return;
    const text = params?.overrideText ?? draft;
    const localAttachments = params?.overrideAttachments ?? [...attachments];
    const preservedKeys = params?.preservedKeys ?? [];
    const selectedQuote = params?.overrideQuote !== undefined ? params.overrideQuote : quoteReply;
    const quotedEdit = !draftRunning && selectedQuote?.turnId && selectedQuote.optionIndex !== undefined &&
      editingSelection(text) && turns.some(x => x.id === selectedQuote.turnId && x.card)
      ? { sourceTurnId: selectedQuote.turnId, tone: selectedQuote.tone, optionIndex: selectedQuote.optionIndex, bubbleIndex: selectedQuote.bubbleIndex, label: "Selected reply" } : null;
    const activeQuote = quotedEdit ? null : selectedQuote;
    // Quote replies and refinements are mutually exclusive; never send both.
    const activeRefine = quotedEdit || (activeQuote ? null : params?.overrideRefine ? { ...params.overrideRefine, label: "Selected reply" } : params?.overrideText !== undefined ? null : refine);
    const running = turns.find(turn => turn.status === "drafting");
    const intent = running && !params && !activeQuote && !activeRefine && !localAttachments.length
      ? pendingDraftIntent(text) : "chat";
    if (running && intent !== "chat") {
      const route = routeUidRef.current;
      setSending(true);
      const stopped = await cancelDraft(running, true);
      if (routeUidRef.current !== route || !viewAliveRef.current) return;
      setSending(false);
      if (!stopped) return;
      if (intent === "cancel") { setDraft(""); return; }
    }
    const directDraft = intent === "replace" || !params && !activeQuote && !draftRunning && suggestsReplies(text, localAttachments.length, turns.length === 0);
    const sendAction = activeRefine ? "refine" : directDraft ? "draft" : params?.retryAction;
    const clearComposer = params?.clearComposer ?? true;

    if (!text.trim() && localAttachments.length === 0 && preservedKeys.length === 0) return;
    if (text.length > 12_000) { setSkippedNote("Message is over 12,000 characters."); return; }

    const myUid = authUser?.uid || "";
    const myRoute = `${isIncognito ? "inc" : params?.overrideThreadId || routeThreadId || "new"}:${myUid}`;
    const ctrl = new AbortController();
    turnAbortRef.current?.abort();
    turnAbortRef.current = ctrl;

    followRef.current = true;
    streamedTextRef.current = "";
    setSending(true);
    setPendingText("");
    setPendingStatusCode("thinking");
    setAnnounce("Sending message");

    try {
      if (isIncognito) {
        const summarizeIncCard = (card: any): string => {
          const sug = card?.suggestions;
          if (Array.isArray(card?.variations)) return card.variations.map((v: any, i: number) => `variation ${i + 1}: ${v.bubbles?.map((b: any) => b.text).join(" / ") || ""}`).join("\n").slice(0, 1600);
          if (!sug || typeof sug !== "object") return "";
          const parts: string[] = [];
          for (const tone of ["real", "smooth", "playful", "bold", "yourStyle"]) {
            const opts = sug[tone];
            if (!Array.isArray(opts)) continue;
            opts.slice(0, 3).forEach((opt: any, idx: number) => {
              const txt = Array.isArray(opt?.bubbles) ? opt.bubbles.map((bb: any) => bb?.text).filter(Boolean).join(" / ") : opt?.text || "";
              if (txt) parts.push(`${tone} #${idx + 1}: ${String(txt).slice(0, 180)}`);
            });
          }
          return parts.join("\n").slice(0, 1600);
        };
        const incHistory = params?.priorTurns ?? turns;
        const prior = incHistory.slice(-10).flatMap((t) => {
          const arr: Array<{ role: "user" | "assistant"; text: string; createdAt?: string; cardSummary?: string; replyQuote?: ReplyQuote }> = [];
          if (t.userText) arr.push({ role: "user", text: t.userText, ...(t.createdAt ? { createdAt: t.createdAt } : {}), ...(t.replyQuote ? { replyQuote: t.replyQuote } : {}) });
          const cSum = t.card ? summarizeIncCard(t.card) : t.status === "drafting" ? "[Reply options for this message are still generating in the background.]" : "";
          if (t.assistantText || cSum) arr.push({ role: "assistant", text: t.assistantText || "(reply card)", ...(t.createdAt ? { createdAt: t.createdAt } : {}), ...(cSum ? { cardSummary: cSum } : {}) });
          return arr;
        });
        const turnKey = params?.overrideTurnKey || `local-${crypto.randomUUID()}`;
        activeSendInfoRef.current = { turnId: turnKey, isIncognito: true };
        const userTurn: UiTurn = {
          id: turnKey,
          localKey: turnKey,
          userText: text,
          attachments: localAttachments.map((a) => a.preview),
          localImages: localAttachments,
          ref: activeRefine ? { sourceTurnId: activeRefine.sourceTurnId, tone: activeRefine.tone, optionIndex: activeRefine.optionIndex, bubbleIndex: activeRefine.bubbleIndex } : undefined,
          action: sendAction,
          replyQuote: activeQuote || undefined,
          assistantText: "",
          status: "pending",
          createdAt: new Date().toISOString(),
        };
        setTurns((previous) => previous.some((turn) => turn.localKey === turnKey) ? previous.map((turn) => turn.localKey === turnKey ? userTurn : turn) : [...previous, userTurn]);
        if (clearComposer) {
          setDraft("");
          setAttachments([]);
          setQuoteReply(null);
          setRefine(null);
          setRestorePrompt(null);
          setSkippedNote(null);
        }
        const historicalImages = incHistory.flatMap((turn) => turn.attachments).filter((key) => key.startsWith("data:image/"));
        const imgs = [
          ...historicalImages.slice(-Math.max(0, 10 - localAttachments.length)).map((data) => ({ data, mimeType: data.slice(5, data.indexOf(";")) })),
          ...localAttachments.map((a) => ({ data: a.data, mimeType: a.mimeType })),
        ].slice(-10);
        setPendingTurnId(turnKey);
        scrollToBottom(false);
        await streamTurn(
          {
            mode: "incognito",
            turnId: turnKey,
            draftInProgress: draftRunning && intent === "chat",
            currentImageCount: localAttachments.length,
            text,
            images: imgs,
            priorTurns: prior,
            sessionId: incognitoSession.current,
            replyQuote: activeQuote || undefined,
            ref: activeRefine ? { sourceTurnId: activeRefine.sourceTurnId, tone: activeRefine.tone, optionIndex: activeRefine.optionIndex, bubbleIndex: activeRefine.bubbleIndex, card: incHistory.find((turn) => turn.id === activeRefine.sourceTurnId)?.card } : undefined,
            action: sendAction,
          },
          {
            signal: ctrl.signal,
            onAccepted: () => { setPendingTurnId(turnKey); },
            onStatus: (c) => { if (routeUidRef.current !== myRoute) return; setPendingStatusCode(c); },
            onDelta: (t) => {
              if (routeUidRef.current !== myRoute) return;
              streamedTextRef.current += t;
              setPendingText((p) => p + t);
            },
            onDone: (turn) => {
              if (routeUidRef.current !== myRoute) return;
              notifyUnavailableAttachments(turn);
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              const doneText = turn.assistantText || streamedTextRef.current || "";
              streamedTextRef.current = "";
              setTurns((p) => p.map((x) => (x.localKey === turnKey ? { ...x, assistantText: doneText, card: turn.card, status: "complete", failedCode: undefined, failedMessage: undefined, id: turn.id || turnKey, createdAt: x.createdAt || new Date().toISOString(), pendingUpload: undefined } : x)));
              setPendingText("");
              setPendingTurnId(null);
              setPendingStatusCode("");
              setSending(false);
              setPreparing(false);
              setRefine(null);
              if (turn.memoryNotice) setMemoryNotice(turn.memoryNotice);
              setAnnounce("Reply ready");
              haptics.success();
            },
            onError: (c, m) => {
              if (routeUidRef.current !== myRoute) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              const partial = streamedTextRef.current;
              streamedTextRef.current = "";
              setTurns((p) => p.map((x) => (x.localKey === turnKey ? { ...x, status: "failed", failedCode: c, failedMessage: m, assistantText: x.assistantText || partial } : x)));
              setPendingText("");
              setPendingTurnId(null);
              setPendingStatusCode("");
              setSending(false);
              setPreparing(false);
              setAnnounce(m);
            },
          }
        );
        return;
      }

      // Regular: candidate IDs for safe retry + immediate optimistic bubble
      const threadId = params?.overrideThreadId || activeThread?.id || routeThreadId || candidateIds.current?.threadId || newThreadId();
      const turnId = newTurnId();
      candidateIds.current = { threadId, turnId };
      activeThreadIdRef.current = threadId;
      activeSendInfoRef.current = { threadId, turnId, isIncognito: false };

      const refPayload = activeRefine ? { sourceTurnId: activeRefine.sourceTurnId, tone: activeRefine.tone, optionIndex: activeRefine.optionIndex, bubbleIndex: activeRefine.bubbleIndex } : undefined;
      const actionPayload = sendAction;

      const optimisticTurn: UiTurn = {
        id: turnId,
        localKey: turnId,
        threadId,
        userText: text,
        attachments: preservedKeys.length ? preservedKeys : localAttachments.map((a) => a.preview),
        replyQuote: activeQuote || undefined,
        assistantText: "",
        status: "pending",
        ref: refPayload,
        action: actionPayload,
        createdAt: new Date().toISOString(),
      };
      setTurns((p) => [...p, optimisticTurn]);
      if (clearComposer) {
        setDraft("");
        setAttachments([]);
        setQuoteReply(null);
        setRefine(null);
        setRestorePrompt(null);
        setSkippedNote(null);
      }
      setPendingTurnId(turnId);
      scrollToBottom(false);

      // Create thread on first send
      if (!routeThreadId && !params?.overrideThreadId) {
        const title = text.trim() ? text.split("\n")[0].trim().slice(0, 56) || "New chat" : "New chat";
        try {
          const created = await createThread({ id: threadId, title, initialText: text });
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          knownTitlesRef.current[threadId] = created.thread.title || title;
          setActiveThread(created.thread);
        } catch {
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: "upstream", failedMessage: "Couldn’t send your message. Try again.", pendingUpload: localAttachments } : x)));
          setSending(false);
          setPreparing(false);
          setPendingText("");
          setPendingStatusCode("");
          setPendingTurnId(null);
          streamedTextRef.current = "";
          turnAbortRef.current = null;
          activeSendInfoRef.current = null;
          setAnnounce("Couldn’t send your message. Try again.");
          setSkippedNote("Couldn’t send your message. Try again.");
          return;
        }
      }

      // Upload images if present
      let keys: string[] = [...preservedKeys];
      if (localAttachments.length) {
        setPreparing(true);
        setPendingStatusCode("uploading");
        try {
          keys = await uploadChatImages(threadId, turnId, localAttachments.map((a) => ({ id: a.id, data: a.data, mimeType: a.mimeType })));
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, attachments: keys, pendingUpload: undefined } : x)));
        } catch {
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          setPreparing(false);
          setSending(false);
          setPendingText("");
          setPendingStatusCode("");
          setPendingTurnId(null);
          streamedTextRef.current = "";
          turnAbortRef.current = null;
          activeSendInfoRef.current = null;
          setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: "upload", failedMessage: "Couldn’t upload those images.", pendingUpload: localAttachments } : x)));
          setAnnounce("Couldn’t upload images. Tap retry on the message.");
          setSkippedNote("Couldn’t upload images. Tap retry on the message.");
          return;
        }
        setPreparing(false);
        setPendingStatusCode("thinking");

        // Intelligent passive voice learning: only on screenshot turns, when enabled, with a 3-min session cooldown
        if (appSettings.autoLearnVoice && Date.now() - lastVoiceLearnRef.current > 3 * 60 * 1000) {
          lastVoiceLearnRef.current = Date.now();
          void triggerPassiveVoiceLearning(
            localAttachments.slice(0, 6) as any,
            (prof) => applyLearnedProfile(prof)
          );
        }
      }

      if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
      await streamTurn(
        { mode: "regular", threadId, turnId, text, attachmentKeys: keys, ref: refPayload, replyQuote: activeQuote || undefined, action: actionPayload },
        {
          signal: ctrl.signal,
          onAccepted: () => {
            if (!routeThreadId && !params?.overrideThreadId) {
              createdInViewRef.current = threadId;
              navigate(`/chat/${threadId}`, { replace: true });
            }
            candidateIds.current = null;
          },
          onStatus: (c) => { if (activeThreadIdRef.current !== threadId) return; setPendingStatusCode(c); },
          onSources: (sources) => {
            if (activeThreadIdRef.current !== threadId) return;
            setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, sources } : x)));
          },
          onDelta: (t) => {
            if (activeThreadIdRef.current !== threadId) return;
            streamedTextRef.current += t;
            setPendingText((p) => p + t);
          },
          onDone: (turn, updatedTitle) => {
            if (activeThreadIdRef.current !== threadId) return;
            notifyUnavailableAttachments(turn);
            turnAbortRef.current = null;
            activeSendInfoRef.current = null;
            setTurns((p) => {
              const found = p.some((x) => x.localKey === turnId);
              const doneText = turn.assistantText || streamedTextRef.current || "";
              if (!found) {
                return [...p, { id: turn.id || turnId, localKey: turnId, threadId, userText: turn.userText ?? text, attachments: turn.attachments ?? keys, replyQuote: turn.replyQuote ?? (activeQuote || undefined), ...(turn.sources ? { sources: turn.sources } : {}), assistantText: doneText, card: turn.card, status: "complete", attempt: turn.attempt, createdAt: new Date().toISOString(), pendingUpload: undefined, failedCode: undefined, failedMessage: undefined }];
              }
              return p.map((x) => (x.localKey === turnId ? { ...x, userText: turn.userText ?? text, attachments: turn.attachments ?? keys, replyQuote: turn.replyQuote ?? x.replyQuote, sources: turn.sources ?? x.sources, assistantText: doneText, card: turn.card, status: "complete", attempt: turn.attempt, pendingUpload: undefined, failedCode: undefined, failedMessage: undefined } : x));
            });
            streamedTextRef.current = "";
            if (turn.memoryNotice) setMemoryNotice(turn.memoryNotice);
            if (updatedTitle) {
              applyThreadTitle(threadId, updatedTitle);
            }
            setPendingText("");
            setPendingTurnId(null);
            setPendingStatusCode("");
            setSending(false);
            setPreparing(false);
            setRefine(null);
            setAnnounce("Reply ready");
            haptics.success();
            void loadThreads(null).catch(() => {});
          },
          onTitle: (nextTitle) => {
            applyThreadTitle(threadId, nextTitle);
          },
          onError: (code, message) => {
            if (activeThreadIdRef.current !== threadId) return;
            turnAbortRef.current = null;
            activeSendInfoRef.current = null;
            const searchFailure = code === "search_answer_failed" || code === "search_unavailable" || code === "search_invalid";
            const partial = searchFailure ? "" : streamedTextRef.current;
            streamedTextRef.current = "";
            setPendingText("");
            setPreparing(false);
            if (code === "active" || code === "interrupted") {
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              setPendingText("");
              setPendingStatusCode("");
              setPendingTurnId(null);
              setSending(false);
              setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "pending", assistantText: x.assistantText || partial } : x)));
              setAnnounce("Still replying…");
              return;
            }
            setSending(false);
            setPendingStatusCode("");
            setPendingTurnId(null);
            setAnnounce(message);
            setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: code, failedMessage: message, assistantText: searchFailure ? "" : (x.assistantText || partial) } : x)));
          },
        }
      );
    } catch {
      if (turnAbortRef.current !== ctrl) return;
      const aborted = ctrl.signal.aborted;
      turnAbortRef.current = null;
      activeSendInfoRef.current = null;
      const partial = streamedTextRef.current;
      streamedTextRef.current = "";
      const failureMessage = aborted ? "Stopped." : "Couldn’t finish that reply.";
      setSending(false);
      setPreparing(false);
      setPendingText("");
      setPendingStatusCode("");
      setPendingTurnId(null);
      setTurns((p) => p.map((x) => (x.status === "pending" ? { ...x, status: "failed", failedCode: aborted ? "aborted" : "upstream", failedMessage: failureMessage, assistantText: x.assistantText || partial } : x)));
      setAnnounce(failureMessage);
    }
  };

  const doSend = () => executeSend();

  const handleStop = () => {
    const info = activeSendInfoRef.current;
    const partial = streamedTextRef.current;
    streamedTextRef.current = "";
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    activeSendInfoRef.current = null;
    setSending(false);
    setPreparing(false);
    setPendingText("");
    setPendingStatusCode("");
    setPendingTurnId(null);
    setAnnounce("Stopped.");
    const markAborted = (x: UiTurn): UiTurn => ({ ...x, status: "failed", failedCode: "aborted", failedMessage: "Stopped.", assistantText: x.assistantText || partial });
    if (info && !info.isIncognito && info.threadId && info.turnId) {
      setTurns((p) => p.map((x) => (x.localKey === info.turnId || x.id === info.turnId ? markAborted(x) : x)));
      void abortTurn(info.threadId, info.turnId).catch(() => {});
    } else {
      setTurns((p) => p.map((x) => (x.status === "pending" ? markAborted(x) : x)));
      if (!isIncognito && activeThreadId) {
        const pending = turns.find((x) => x.status === "pending");
        if (pending) void abortTurn(activeThreadId, pending.id).catch(() => {});
      }
    }
  };

  const handleSaveEdit = async (turn: UiTurn, idx: number) => {
    if (editingBusy) return;
    const nextText = editingDraft.trim();
    const r2Keys = turn.attachments.filter((a) => a.startsWith("r2:") || a.startsWith("chat/"));
    const incognitoImages = isIncognito ? (turn.localImages || []) : [];
    if (!nextText && (isIncognito ? incognitoImages.length === 0 : r2Keys.length === 0)) {
      setEditError("Add a message to resend.");
      return;
    }
    if (editingDraft.length > 12_000 || nextText.length > 12_000) {
      setEditError("Keep your message to 12,000 characters.");
      return;
    }
    if (sending || preparing || activeSendInfoRef.current || loadingThread || threadError || turns.some((x) => x.status === "pending")) {
      setEditError("Wait for the current reply to finish.");
      return;
    }
    const foundIdx = turns.findIndex((x) => x.localKey === turn.localKey);
    const useIdx = foundIdx >= 0 ? foundIdx : idx;
    setEditError(null);
    setEditingBusy(true);
    if (isIncognito) {
      setEditingBusy(false);
      for (const removed of turns.slice(useIdx)) {
        const controller = backgroundStreamsRef.current.get(removed.localKey);
        backgroundStreamsRef.current.delete(removed.localKey);
        controller?.abort();
      }
      setEditingTurnKey(null);
      setEditingDraft("");
      setTurns((p) => p.slice(0, useIdx));
      await executeSend({
        overrideText: nextText,
        overrideAttachments: incognitoImages,
        overrideQuote: turn.replyQuote || null,
        priorTurns: turns.slice(0, useIdx),
        clearComposer: false,
      });
      return;
    }
    const tid = activeThreadId;
    if (!tid) {
      setEditingBusy(false);
      setEditError("Couldn’t edit that message. Try again.");
      return;
    }
    try {
      await rewindThread(tid, turn.id, { keepAnchorMedia: r2Keys.length > 0 });
    } catch {
      setEditingBusy(false);
      setEditError("Couldn’t edit that message. Try again.");
      return;
    }
    // Rewind succeeded: now it is safe to close the editor and reslice the transcript.
    setEditingBusy(false);
    setEditingTurnKey(null);
    setEditingDraft("");
    setEditError(null);
    for (const removed of turns.slice(useIdx)) {
      const controller = backgroundStreamsRef.current.get(removed.localKey);
      backgroundStreamsRef.current.delete(removed.localKey);
      controller?.abort();
    }
    setTurns((p) => p.slice(0, useIdx));
    candidateIds.current = null;
    await executeSend({
      overrideText: nextText,
      overrideAttachments: [],
      preservedKeys: r2Keys,
      overrideQuote: turn.replyQuote || null,
      overrideThreadId: tid,
      clearComposer: false,
    });
  };

  const canCopyFailedTurn = (turn: UiTurn): boolean =>
    Boolean(turn.userText.trim()) || Boolean(turn.pendingUpload?.length) || (isIncognito && Boolean(turn.localImages?.length));

  const restoreFailedTurn = (turn: UiTurn) => {
    if (sending || preparing) return;
    const restoredImages = turn.pendingUpload?.length ? turn.pendingUpload : (isIncognito ? turn.localImages : undefined);
    setRefine(null);
    setQuoteReply(turn.replyQuote || null);
    setDraft(turn.userText);
    setAttachments(restoredImages?.length ? restoredImages : []);
    setRestorePrompt(null);
    setSkippedNote(null);
    setAnnounce(turn.userText ? "Copied to composer." : "Images restored to composer.");
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const reuseFailedTurn = (turn: UiTurn) => {
    if (sending || preparing) return;
    if (canCopyFailedTurn(turn)) {
      if (draft.trim().length > 0 || attachments.length > 0) {
        setRestorePrompt(turn);
        setAnnounce("Composer already has content. Choose Replace to use this message.");
        return;
      }
      restoreFailedTurn(turn);
      return;
    }
    // Older screenshot-only failure: open the editor so resend keeps the stored attachments.
    setEditingTurnKey(turn.localKey);
    setEditingDraft(turn.userText);
    setEditError(null);
    setEditingBusy(false);
    setAnnounce("Edit and resend to retry this message.");
  };

  const retryTurn = async (turn: UiTurn) => {
    if (sending || preparing || activeSendInfoRef.current) return;
    const latestFailed = turns.at(-1);
    if (!isIncognito && (turn.status === "draft_failed" || (latestFailed?.status === "failed" && latestFailed.localKey === turn.localKey))) {
      const tid = turn.threadId || activeThreadId;
      if (!tid || sending || activeSendInfoRef.current) return;
      const ctrl = new AbortController();
      turnAbortRef.current?.abort();
      turnAbortRef.current = ctrl;
      activeSendInfoRef.current = { threadId: tid, turnId: turn.id, isIncognito: false };
      streamedTextRef.current = "";
      setSending(true);
      setPendingText("");
      setPendingStatusCode("thinking");
      setEditError(null);
      setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "pending", failedCode: undefined, failedMessage: undefined, assistantText: "", sources: undefined } : x)));
      setPendingTurnId(turn.id);

      try {
        if (!activeThread) {
          const created = await createThread({ id: tid, title: turn.userText.slice(0, 56) || "New chat" });
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          knownTitlesRef.current[tid] = created.thread.title || turn.userText.slice(0, 56) || "New chat";
          setActiveThread(created.thread);
          activeThreadIdRef.current = tid;
        }
      } catch {
        if (turnAbortRef.current !== ctrl) return;
        turnAbortRef.current = null;
        activeSendInfoRef.current = null;
        setSending(false);
        setPreparing(false);
        setPendingText("");
        setPendingStatusCode("");
        setPendingTurnId(null);
        streamedTextRef.current = "";
        const message = "Couldn’t send your message. Try again.";
        setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: "upstream", failedMessage: message } : x)));
        setAnnounce(message);
        setSkippedNote(message);
        return;
      }
      let keys = turn.attachments.filter((a) => a.startsWith("r2:") || a.startsWith("chat/"));
      if (turn.pendingUpload?.length) {
        setPreparing(true);
        setPendingStatusCode("uploading");
        try {
          keys = await uploadChatImages(tid, turn.id, turn.pendingUpload.map((a) => ({ id: a.id, data: a.data, mimeType: a.mimeType })));
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, attachments: keys, pendingUpload: undefined } : x)));
        } catch {
          if (turnAbortRef.current !== ctrl) return;
          setPreparing(false);
          setSending(false);
          setPendingText("");
          setPendingStatusCode("");
          setPendingTurnId(null);
          streamedTextRef.current = "";
          turnAbortRef.current = null;
          activeSendInfoRef.current = null;
          setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: "upload", failedMessage: "Couldn’t upload those images." } : x)));
          setAnnounce("Couldn’t upload images. Tap retry on the message.");
          setSkippedNote("Couldn’t upload images. Tap retry on the message.");
          return;
        }
        setPreparing(false);
      }

      setPendingStatusCode("thinking");
      try {
        await streamTurn(
          { mode: "regular", threadId: tid, turnId: turn.id, text: turn.userText, attachmentKeys: keys, ref: turn.ref, replyQuote: turn.replyQuote, action: turn.action },
          {
            signal: ctrl.signal,
            onAccepted: () => {
              if (!routeThreadId) {
                createdInViewRef.current = tid;
                navigate(`/chat/${tid}`, { replace: true });
              }
            },
            onStatus: (c) => { if (activeThreadIdRef.current !== tid) return; setPendingStatusCode(c); },
            onSources: (sources) => {
              if (activeThreadIdRef.current !== tid) return;
              setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, sources } : x)));
            },
            onDelta: (t) => {
              if (activeThreadIdRef.current !== tid) return;
              streamedTextRef.current += t;
              setPendingText((p) => p + t);
            },
            onDone: (done, updatedTitle) => {
              if (activeThreadIdRef.current !== tid) return;
              notifyUnavailableAttachments(done);
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              const doneText = done.assistantText || streamedTextRef.current || "";
              streamedTextRef.current = "";
              setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, assistantText: doneText, card: done.card, sources: done.sources ?? x.sources, status: "complete", pendingUpload: undefined, failedCode: undefined, failedMessage: undefined } : x)));
              if (done.memoryNotice) setMemoryNotice(done.memoryNotice);
              if (updatedTitle) {
                applyThreadTitle(tid, updatedTitle);
              }
              setPendingText(""); setSending(false); setPreparing(false); setPendingTurnId(null); setPendingStatusCode(""); setAnnounce("Reply ready");
              haptics.success();
              void loadThreads(null).catch(() => {});
            },
            onTitle: (nextTitle) => {
              applyThreadTitle(tid, nextTitle);
            },
            onError: (code, message) => {
              if (activeThreadIdRef.current !== tid) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              const searchFailure = code === "search_answer_failed" || code === "search_unavailable" || code === "search_invalid";
              const partial = searchFailure ? "" : streamedTextRef.current;
              streamedTextRef.current = "";
              setPendingText("");
              setPreparing(false);
              if (code === "active" || code === "interrupted") {
                turnAbortRef.current = null;
                activeSendInfoRef.current = null;
                setPendingText("");
                setPendingStatusCode("");
                setPendingTurnId(null);
                setSending(false);
                setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "pending", assistantText: x.assistantText || partial } : x)));
                setAnnounce("Still replying…");
                return;
              }
              setSending(false); setPendingTurnId(null); setPendingStatusCode("");
              setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: code, failedMessage: message, assistantText: searchFailure ? "" : (x.assistantText || partial) } : x)));
              setAnnounce(message);
            },
          }
        );
      } catch {
        if (turnAbortRef.current !== ctrl) return;
        turnAbortRef.current = null;
        activeSendInfoRef.current = null;
        const partial = streamedTextRef.current;
        streamedTextRef.current = "";
        setSending(false); setPreparing(false); setPendingText(""); setPendingTurnId(null); setPendingStatusCode("");
        const aborted = ctrl.signal.aborted;
        const message = aborted ? "Stopped." : "Couldn’t finish that reply.";
        setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: aborted ? "aborted" : "upstream", failedMessage: message, assistantText: x.assistantText || partial } : x)));
        setAnnounce(message);
      }
    } else if (isIncognito && (turn.status === "draft_failed" || latestFailed?.localKey === turn.localKey)) {
      const priorTurns = turns.slice(0, turns.findIndex((existing) => existing.localKey === turn.localKey));
      await executeSend({ overrideText: turn.userText, overrideTurnKey: turn.localKey, overrideRefine: turn.ref, retryAction: turn.action, priorTurns, clearComposer: false,
        overrideAttachments: turn.localImages || [],
        overrideQuote: turn.replyQuote || null });
    } else {
      reuseFailedTurn(turn);
    }
  };

  // Reattach to durable server-side turns after reload/navigation instead of
  // polling with a manual "check again" state. One stream per pending turn;
  // network drops reconnect automatically, and server generation is never
  // cancelled by leaving the page.
  const pendingResumeTurn = useMemo(() => {
    if (isIncognito || loadingThread || !activeThreadId) return undefined;
    const eligible = (turn: UiTurn) => {
      if (!turn.id) return false;
      if (backgroundStreamsRef.current.has(turn.localKey)) return false;
      const key = `${activeThreadId}:${turn.id}`;
      if (resumeRef.current?.key === key) return true;
      return !activeSendInfoRef.current || activeSendInfoRef.current.turnId !== turn.id;
    };
    return turns.find((turn) => turn.status === "pending" && eligible(turn))
      || turns.find((turn) => turn.status === "drafting" && eligible(turn));
  }, [turns, isIncognito, loadingThread, activeThreadId]);
  const pendingResumeKey = pendingResumeTurn && activeThreadId ? `${activeThreadId}:${pendingResumeTurn.id}` : null;

  useEffect(() => {
    if (!pendingResumeKey || !pendingResumeTurn || isIncognito || !activeThreadId) return;
    if (resumeRef.current?.key === pendingResumeKey) return;
    const tid = activeThreadId;
    const turnId = pendingResumeTurn.id;
    const localKey = pendingResumeTurn.localKey;
    const key = pendingResumeKey;
    const controller = new AbortController();
    resumeRef.current = { key, controller };
    let disposed = false;
    let retryTimer: number | null = null;
    let attempt = 0;

    const finishTerminal = () => {
      if (turnAbortRef.current === controller) turnAbortRef.current = null;
      if (activeSendInfoRef.current?.turnId === turnId) activeSendInfoRef.current = null;
      if (resumeRef.current?.key === key) resumeRef.current = null;
    };

    const applyFailure = (code: string, message: string) => {
      if (disposed) return;
      const draftFailed = code === "draft_failed";
      const stopped = code === "aborted" || code === "stopped";
      const failureMessage = message || (stopped ? "Stopped." : draftFailed ? "Couldn?t finish those options." : "Couldn?t finish that reply.");
      const partial = streamedTextRef.current;
      streamedTextRef.current = "";
      setTurns((previous) => previous.map((turn) => (
        turn.localKey === localKey || turn.id === turnId
          ? {
              ...turn,
              status: draftFailed ? "draft_failed" : "failed",
              failedCode: stopped || draftFailed ? "aborted" : (code || "upstream"),
              failedMessage: failureMessage,
              assistantText: turn.assistantText || partial,
            }
          : turn
      )));
      finishTerminal();
      setPendingText("");
      setPendingTurnId(null);
      setPendingStatusCode("");
      setSending(false);
      setPreparing(false);
      setAnnounce(failureMessage);
    };

    const applyDone = (turn: any, updatedTitle?: string) => {
      if (disposed) return;
      const doneText = turn.assistantText || streamedTextRef.current || "";
      setTurns((previous) => {
        const found = previous.some((x) => x.localKey === localKey || x.id === turnId);
        if (!found) {
          return [...previous, {
            id: turn.id || turnId, localKey, threadId: tid,
            userText: turn.userText || "", attachments: turn.attachments || [],
            ...(turn.sources ? { sources: turn.sources } : {}),
            replyQuote: turn.replyQuote, assistantText: doneText, card: turn.card,
            status: "complete", attempt: turn.attempt, createdAt: new Date().toISOString(),
            pendingUpload: undefined, failedCode: undefined, failedMessage: undefined,
          } as UiTurn];
        }
        return previous.map((x) => (x.localKey === localKey || x.id === turnId ? {
          ...x, ...turn, id: turn.id || x.id, localKey, threadId: tid,
          assistantText: doneText, status: "complete",
          pendingUpload: undefined, failedCode: undefined, failedMessage: undefined,
        } : x));
      });
      if (turn.memoryNotice) setMemoryNotice(turn.memoryNotice);
      if (updatedTitle) applyThreadTitle(tid, updatedTitle);
      streamedTextRef.current = "";
      finishTerminal();
      setPendingText("");
      setPendingTurnId(null);
      setPendingStatusCode("");
      setSending(false);
      setPreparing(false);
      setAnnounce("Reply ready");
      haptics.success();
      void loadThreads(null).catch(() => {});
    };

    const run = async () => {
      if (disposed || controller.signal.aborted) return;
      attempt += 1;
      turnAbortRef.current = controller;
      activeSendInfoRef.current = { threadId: tid, turnId, isIncognito: false };
      setSending(true);
      setPendingTurnId(turnId);
      setPendingStatusCode(attempt === 1 ? "thinking" : "reconnecting");
      streamedTextRef.current = "";
      setPendingText("");
      let terminal = false;
      let streamError: { code: string; message: string } | null = null;
      try {
        await resumeChatTurn(tid, turnId, {
          signal: controller.signal,
          onAccepted: () => { if (!disposed) setPendingStatusCode("thinking"); },
          onStatus: (code) => { if (!disposed) setPendingStatusCode(code); },
          onSources: (sources) => {
            if (disposed) return;
            setTurns((previous) => previous.map((turn) => (
              turn.localKey === localKey || turn.id === turnId ? { ...turn, sources } : turn
            )));
          },
          onDraftPreview: (previewCard) => {
            if (!disposed) setTurns(previous => previous.map(t => t.localKey === localKey && t.status === "drafting" ? { ...t, previewCard } : t));
          },
          onDraftStarted: (draftTurn) => {
            if (disposed) return;
            setTurns((previous) => previous.map((turn) => (
              turn.localKey === localKey || turn.id === turnId
                ? {
                    ...turn,
                    status: "drafting",
                    assistantText: draftTurn?.assistantText || turn.assistantText || streamedTextRef.current,
                    attempt: draftTurn?.attempt ?? turn.attempt,
                    draftStartedAt: turn.draftStartedAt || Date.now(),
                  }
                : turn
            )));
            streamedTextRef.current = "";
            setPendingText("");
            setPendingTurnId(null);
            setPendingStatusCode("");
            setSending(false);
            if (turnAbortRef.current === controller) turnAbortRef.current = null;
            if (activeSendInfoRef.current?.turnId === turnId) activeSendInfoRef.current = null;
            setAnnounce("Options are generating. You can keep chatting.");
          },
          onDelta: (delta) => {
            if (disposed) return;
            streamedTextRef.current += delta;
            setPendingText((previous) => previous + delta);
          },
          onDone: (turn, updatedTitle) => {
            terminal = true;
            applyDone(turn, updatedTitle);
          },
          onError: (code, message) => {
            streamError = { code: code || "upstream", message: message || "Couldn?t finish that reply." };
          },
        });
      } catch {
        if (disposed || controller.signal.aborted) return;
        streamError = { code: "interrupted", message: "Connection interrupted. Reconnecting?" };
      }
      if (disposed || controller.signal.aborted || terminal) return;
      if (streamError && streamError.code !== "interrupted" && streamError.code !== "active") {
        applyFailure(streamError.code, streamError.message);
        return;
      }
      if (!disposed) {
        setPendingStatusCode("reconnecting");
        setPendingTurnId(turnId);
        setSending(true);
        retryTimer = window.setTimeout(() => { void run(); }, Math.min(3000, 700 + attempt * 400));
      }
    };

    void run();
    return () => {
      disposed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      controller.abort();
      if (resumeRef.current?.key === key) resumeRef.current = null;
      if (turnAbortRef.current === controller) turnAbortRef.current = null;
      if (activeSendInfoRef.current?.turnId === turnId) activeSendInfoRef.current = null;
    };
    // Only restart when the pending turn identity changes, not on every delta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingResumeKey, isIncognito, activeThreadId, applyThreadTitle, loadThreads]);

  const cancelDraft = async (turn: UiTurn, superseded = false) => {
    if (cancelDraftBusyRef.current === turn.localKey) return;
    const tid = activeThreadId;
    cancelDraftBusyRef.current = turn.localKey;
    setDraftCancelBusyKey(turn.localKey);
    setDraftCancelError(null);
    try {
      if (!isIncognito && tid) {
        try {
          await abortTurn(tid, turn.id);
        } catch {
          const message = "Couldn’t stop those options. Try again.";
          setDraftCancelError({ key: turn.localKey, message });
          setAnnounce(message);
          return;
        }
      }
      backgroundStreamsRef.current.get(turn.localKey)?.abort();
      backgroundStreamsRef.current.delete(turn.localKey);
      setTurns((previous) => previous.map((existing) => existing.localKey === turn.localKey ? { ...existing, status: "draft_failed", failedCode: "aborted", failedMessage: "Stopped." } : existing));
      setAnnounce("Options stopped.");
      if (superseded) return true;
      if (!isIncognito && tid) {
        try {
          const saved = await reconcileTurn(tid, turn.id);
          if (saved && activeThreadIdRef.current === tid) {
            const normalized = saved.status === "expired" ? "failed" : saved.status;
            setTurns((previous) => previous.map((existing) => existing.localKey === turn.localKey ? {
              ...existing,
              ...saved,
              localKey: existing.localKey,
              status: normalized === "complete" ? "complete" : normalized === "drafting" ? "drafting" : "draft_failed",
              failedCode: normalized === "complete" ? undefined : "aborted",
              failedMessage: normalized === "complete" ? undefined : "Stopped.",
              draftStartedAt: normalized === "drafting" ? (existing.draftStartedAt || (existing.createdAt ? Date.parse(existing.createdAt) : undefined)) : existing.draftStartedAt,
            } : existing));
            if (normalized === "complete") {
              if (saved.memoryNotice) setMemoryNotice(saved.memoryNotice);
              setAnnounce("Reply ready");
              haptics.success();
            }
          }
        } catch { /* The local draft_failed state is already settled. */ }
      }
    } finally {
      if (cancelDraftBusyRef.current === turn.localKey) {
        cancelDraftBusyRef.current = null;
        setDraftCancelBusyKey((key) => (key === turn.localKey ? null : key));
      }
    }
  };

  useLayoutEffect(() => {
    const anchor = olderAnchor.current;
    olderAnchor.current = null;
    const el = scrollRef.current;
    if (anchor && el?.contains(anchor.node) && !followRef.current) {
      // Native scroll anchoring may already have compensated some or all of the shift.
      el.scrollTop += anchor.node.getBoundingClientRect().top - anchor.top;
    }
  }, [turns, turnsCursor]);

  // Fill short viewports and handle someone already scrolling a cached transcript.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !turnsCursor || olderError || !historyReady || loadingOlder) return;
    if (el.scrollHeight <= el.clientHeight + 80 || (!followRef.current && el.scrollTop < 480)) void loadOlderMessages();
  }, [turnsCursor, historyReady, olderError, loadingOlder]);

  const loadOlderMessages = async () => {
    const tid = activeThreadId;
    if (!historyReady || !tid || !turnsCursor || olderLoadRef.current || loadingOlder) return;
    const token = Symbol();
    olderLoadRef.current = token;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const result = await getThread(tid, { cursor: turnsCursor });
      if (activeThreadIdRef.current !== tid || olderLoadRef.current !== token) return;
      if (!result.turns || result.nextCursor === turnsCursor) throw Error("Invalid history page");
      // Measure at response time: the reader may still be scrolling during fetch.
      const node = scrollRef.current?.querySelector<HTMLElement>("article[data-turn]");
      if (node && !followRef.current) olderAnchor.current = { node, top: node.getBoundingClientRect().top };
      const older = normalizeWireTurns(result.turns);
      setTurns(previous => {
        const ids = new Set(previous.map(turn => turn.id));
        return [...older.filter(turn => !ids.has(turn.id)), ...previous];
      });
      setTurnsCursor(result.nextCursor || null);
    } catch {
      if (olderLoadRef.current === token) setOlderError("Couldn’t load older messages.");
    } finally {
      if (olderLoadRef.current === token) {
        olderLoadRef.current = null;
        setLoadingOlder(false);
      }
    }
  };

  const title = useMemo(() => {
    if (isIncognito) return "Incognito";
    if (activeThread?.title) return activeThread.title;
    if (threadError || loadingThread || threadsLoading || !threadsLoaded) return "";
    if (routeThreadId && !activeThread) return "";
    return "New chat";
  }, [isIncognito, activeThread, threadError, loadingThread, routeThreadId, threadsLoading, threadsLoaded]);

  const openThreadNote = () => {
    const initial = activeThread?.context_note || "";
    setThreadNoteDraft(initial);
    setThreadNoteInitial(initial);
    setThreadNoteError(null);
    setThreadNoteBusy(false);
    setEditingThreadNote(true);
  };

  const closeThreadNote = () => {
    if (threadNoteBusy) return;
    setEditingThreadNote(false);
    setThreadNoteError(null);
  };

  const saveThreadNote = async () => {
    if (!activeThreadId || threadNoteBusy) return;
    const trimmed = threadNoteDraft.trim().slice(0, 500);
    setThreadNoteError(null);
    setThreadNoteBusy(true);
    try {
      const updated = await updateThreadNote(activeThreadId, trimmed);
      setActiveThread(updated.thread);
      setThreads((p) => p.map((th) => (th.id === activeThreadId ? { ...th, context_note: updated.thread.context_note } : th)));
      setEditingThreadNote(false);
      haptics.success();
    } catch {
      setThreadNoteError("Couldn’t save thread note. Try again.");
    } finally {
      setThreadNoteBusy(false);
    }
  };

  const handleMarkSentReply = useCallback(async (sentText: string, original?: string) => {
    const snippet = sentText.replace(/\s+/g, " ").trim().slice(0, 240);
    if (!snippet || isIncognito || !activeThreadId) return false;
    try {
      const sentLog = await recordThreadSent(activeThreadId, {
        text: snippet,
        originalText: original?.trim() || undefined,
      });
      if (activeThreadIdRef.current !== activeThreadId) return true;
      setActiveThread((cur) => (cur && cur.id === activeThreadId ? { ...cur, sentLog } : cur));
      setThreads((p) => p.map((th) => (th.id === activeThreadId ? { ...th, sentLog } : th)));
      toast("Saved what you sent for Kai", "success");
      if (appSettings.autoLearnVoice) {
        if (original && original.trim() !== sentText.trim()) {
          void triggerPassiveVoiceLearning([], profile => applyLearnedProfile(profile), { original, sent: sentText });
        } else {
          void learnVoiceSamples({ sampleTexts: [snippet] }).then((res) => {
            if (res.profile) applyLearnedProfile(res.profile);
          }).catch(() => {});
        }
      }
      return true;
    } catch {
      toast("Couldn’t save what you sent. Try again.", "error");
      return false;
    }
  }, [isIncognito, activeThreadId, toast, appSettings.autoLearnVoice, applyLearnedProfile]);

  const handleNewIncognito = () => {
    if (isIncognito) {
      if (hasContent) setLeaveConfirm({ kind: "restart", onConfirm: () => resetIncognitoSession() });
      else resetIncognitoSession();
    } else {
      navigate("/chat/incognito");
    }
  };

  const cancelLeaveConfirm = () => {
    setLeaveConfirm(null);
    if (incognitoBlocker.state === "blocked") incognitoBlocker.reset();
  };

  const confirmLeave = () => {
    if (leaveConfirm) {
      const { onConfirm } = leaveConfirm;
      setLeaveConfirm(null);
      onConfirm();
      return;
    }
    if (incognitoBlocker.state === "blocked") incognitoBlocker.proceed();
  };

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith("image/"));
    if (files.length) setDroppedFiles(files);
  };

  const leaveModalOpen = Boolean(leaveConfirm) || incognitoBlocker.state === "blocked";
  const leaveModalRestart = leaveConfirm?.kind === "restart";

  return (
    <div
      className="chat-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{ position: "relative", height: "100dvh", maxHeight: "100dvh", width: "100%", overflow: "hidden", overscrollBehavior: "none", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)", backgroundColor: "#F5EFE6", paddingTop: "env(safe-area-inset-top)", paddingBottom: 0, paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
    >
      <AnimatePresence>
        {dragActive && (
          <motion.div
            key="drag-overlay"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.16 }}
            aria-hidden="true"
            style={{
              position: "fixed", inset: 12, zIndex: 85, borderRadius: 24,
              backgroundColor: "rgba(253, 250, 245, 0.92)",
              border: "2px dashed #C8522A",
              display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10,
              pointerEvents: "none",
            }}
          >
            <div style={{ width: 52, height: 52, borderRadius: 16, backgroundColor: "#F5E8E0", display: "flex", alignItems: "center", justifyContent: "center", color: "#C8522A" }}>
              <ImagePlus size={26} />
            </div>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208", margin: 0 }}>Drop images to attach</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.55)", margin: 0 }}>PNG, JPEG, or WebP (up to 10 images)</p>
          </motion.div>
        )}
      </AnimatePresence>
      <style>{`
        @keyframes rizzbot-dot { 0%, 80%, 100% { opacity: 0.25; transform: translateY(0); } 40% { opacity: 0.9; transform: translateY(-2px); } }
      `}</style>
      <h1 className="sr-only">Chat</h1>
      <div aria-live="polite" aria-atomic="true" className="sr-only"><span key={announcement.id}>{announcement.text}</span></div>

      <div style={{ display: "flex", minHeight: 0, flex: 1 }}>
        {isDesktop && !isIncognito && (
          <aside aria-label="Saved chats" style={{ flex: "0 0 256px", minWidth: 0, borderRight: "1px solid #E8E0D4", backgroundColor: "#FDFAF5", display: "flex", flexDirection: "column", minHeight: 0 }}>
            <DesktopThreadList
              threads={threads} activeId={activeThreadId} hasMore={Boolean(threadsCursor)}
              onLoadMore={() => void loadThreads(threadsCursor)} loading={threadsLoading}
              error={threadsError} onRetry={() => void loadThreads(threadsErrorCursorRef.current)}
              onOpen={(id) => navigate(`/chat/${id}`)}
              onNew={() => navigate("/chat")}
              onNewIncognito={() => handleNewIncognito()}
              onRename={async (id, t) => {
                await renameThread(id, t);
                applyThreadTitle(id, t, { manual: true });
              }}
              onDelete={async (id) => {
                setDeletingId(id);
                try {
                  await deleteThread(id);
                  if (authUser?.uid) clearCachedThread(authUser.uid, id);
                  setThreads((p) => p.filter((x) => x.id !== id));
                  setActiveThread((a) => (a && a.id === id ? null : a));
                  if (activeThreadId === id) navigate("/chat");
                } finally {
                  setDeletingId(null);
                }
              }}
              deletingId={deletingId}
            />
          </aside>
        )}

        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
          <header style={{ position: "relative", zIndex: 30, flexShrink: 0, height: 44, display: "flex", alignItems: "center", gap: 4, padding: "0 10px", boxShadow: "inset 0 -1px 0 rgba(26, 18, 8, 0.08)", backgroundColor: "rgba(245, 239, 230, 0.92)", backdropFilter: "blur(10px)", maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined }}>
            {!isDesktop && (
              <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Open chats" className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#EFE6DA] active:scale-[0.94]" style={{ width: 34, height: 34, border: "none", background: "none", color: "#1A1208" }}>
                <Menu size={18} strokeWidth={2} />
              </button>
            )}
            {isIncognito ? (
              <>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md" style={{ backgroundColor: "#F5E8E0", boxShadow: "0 0 0 1px rgba(168,64,28,0.16)" }}>
                  <Lock size={12} color="#A8401C" aria-hidden="true" />
                  <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", letterSpacing: "-0.01em" }} aria-describedby="incognito-desc">Incognito</span>
                </span>
                <span className="flex-1" />
                <span id="incognito-desc" className="sr-only">Uses saved memory. This chat won’t be saved.</span>
                <button type="button" onClick={() => navigate("/chat")} aria-label="Close incognito chat" className="cursor-pointer transition-colors hover:bg-[#EFE6DA] active:scale-[0.96]" style={{ height: 30, padding: "0 10px", borderRadius: 8, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.1)", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208" }}>
                  Close
                </button>
              </>
            ) : (
              <>
                <span className="truncate" title={title} style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, letterSpacing: "-0.015em", color: "#1A1208", paddingLeft: isDesktop ? 4 : 2 }}>{title}</span>
                {!isDesktop && (
                  <button type="button" aria-label="Quick mode" title="Quick mode"
                    onClick={() => navigate("/quick", { state: { fromChat: true } })}
                    className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#EFE6DA] active:scale-[0.94]"
                    style={{ width: 34, height: 34, border: "none", background: "none", color: "#1A1208" }}>
                    <Zap size={16} strokeWidth={1.8} />
                  </button>
                )}
                {!isDesktop && activeThreadId && (
                  <button
                    type="button"
                    onClick={() => navigate("/chat")}
                    aria-label="New chat"
                    className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#EFE6DA] active:scale-[0.94]"
                    style={{ width: 34, height: 34, border: "none", background: "none", color: "#1A1208" }}
                  >
                    <SquarePen size={16.5} strokeWidth={1.9} />
                  </button>
                )}
                {activeThreadId && (
                  <ThreadOverflowMenu
                    onRename={async (t) => {
                      if (activeThreadId) {
                        await renameThread(activeThreadId, t);
                        applyThreadTitle(activeThreadId, t, { manual: true });
                      }
                    }}
                    onOpenNote={openThreadNote}
                    onDelete={async () => {
                      if (!activeThreadId) return;
                      const id = activeThreadId;
                      await deleteThread(id);
                      if (authUser?.uid) clearCachedThread(authUser.uid, id);
                      setThreads((p) => p.filter((x) => x.id !== id));
                      setActiveThread((a) => (a && a.id === id ? null : a));
                      navigate("/chat");
                    }}
                    currentTitle={title}
                  />
                )}
              </>
            )}
          </header>

          {!isIncognito && activeThread?.context_note?.trim() && (
            <div style={{ boxShadow: "inset 0 -1px 0 rgba(26,18,8,0.065)", backgroundColor: "#FBF7F0", padding: "4px 12px" }}>
              <button
                type="button"
                onClick={openThreadNote}
                title="Edit thread note"
                className="cursor-pointer w-full flex items-center gap-1.5 text-left max-w-[680px] mx-auto hover:opacity-80"
                style={{ background: "none", border: "none", padding: 0 }}
              >
                <NotebookPen size={12} color="#C8522A" className="shrink-0" />
                <span className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.68)" }}>
                  <strong style={{ fontWeight: 600, color: "#9E3B1A" }}>Context:</strong> {activeThread.context_note.replace(/\n/g, " · ")}
                </span>
              </button>
            </div>
          )}

          <div ref={scrollRef} onScroll={onScroll} role="log" aria-label="Conversation" style={{ isolation: "isolate", flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", padding: isDesktop ? "14px 20px" : "8px 12px", maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined }}>
            {threadError ? (
              <div style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid #E8E0D4", padding: 20, textAlign: "center" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, color: "#1A1208" }}>{threadError}</p>
                <div className="flex gap-2 justify-center mt-3">
                  <button type="button" onClick={() => { createdInViewRef.current = null; setThreadReload((value) => value + 1); }} className="cursor-pointer" style={{ height: 44, padding: "0 18px", borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Retry</button>
                  <button type="button" onClick={() => navigate("/chat")} className="cursor-pointer" style={{ height: 44, padding: "0 18px", borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>Back to chats</button>
                </div>
              </div>
            ) : loadingThread ? (
              <div className="flex flex-col gap-3 pt-4">
                <div className="self-end h-10 w-44 rounded-2xl bg-[#EFE6DA] animate-pulse" />
                <div className="self-start h-16 w-64 rounded-2xl bg-[#FDFAF5] border border-[#E8E0D4] animate-pulse" />
              </div>
            ) : turns.length === 0 && !sending ? (
              !attachments.length && !draft.trim() ? <div className="kai-welcome">
                <h1>{isIncognito ? "Off the record" : "What’s going on?"}</h1>
                <p>{isIncognito ? "This chat disappears when you leave. Saved memory can still shape replies." : "Send a screenshot for replies, or tell me the whole story."}</p>
                <button type="button" onClick={() => pickerRef.current?.click()}>
                  <ImagePlus size={18} /> Add screenshots
                </button>
              </div> : null
            ) : (
              <div>
                {turnsCursor && (
                  <>
                    {olderError && (
                      <div role="alert" className="flex items-center justify-between gap-2 mb-2" style={{ padding: "0 2px" }}>
                        <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#A8401C" }}>{olderError}</span>
                        <button type="button" onClick={() => { setOlderError(null); void loadOlderMessages(); }} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 12px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208" }}>
                          Retry
                        </button>
                      </div>
                    )}
                    {!olderError && <div role="status" className="h-6 text-center text-xs text-[#78695B]">
                      {loadingOlder ? "Loading earlier messages…" : null}
                    </div>}
                  </>
                )}
                {turns.map((t, turnIdx) => (
                  <ChatTurnRow
                    key={t.localKey}
                    turn={t}
                    isLatest={turnIdx === turns.length - 1}
                    isIncognito={isIncognito}
                    sending={sending}
                    preparing={preparing}
                    draftRunning={draftRunning}
                    isEditing={editingTurnKey === t.localKey}
                    editingDraft={editingDraft}
                    editingBusy={editingBusy}
                    editError={editError}
                    copiedUser={copiedUserKey === t.localKey}
                    isThisTurnPending={Boolean(pendingTurnId) && (t.localKey === pendingTurnId || t.id === pendingTurnId)}
                    pendingText={pendingText}
                    pendingStatusCode={pendingStatusCode}
                    waitingSeconds={waitingSeconds}
                    isLiveReply={liveReplyKeysRef.current.has(t.localKey)}
                    prefersReducedMotion={prefersReducedMotion}
                    draftCancelBusy={draftCancelBusyKey === t.localKey}
                    draftCancelError={draftCancelError?.key === t.localKey ? draftCancelError.message : null}
                    canCopyFailed={canCopyFailedTurn(t)}
                    onQuote={(q) => {
                      applyQuoteReply(q);
                      textareaRef.current?.focus();
                    }}
                    onRefine={(r) => {
                      applyRefine(r);
                      textareaRef.current?.focus();
                      haptics.light();
                    }}
                    onImageLoad={() => {
                      if (followRef.current && scrollRef.current) {
                        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                      }
                    }}
                    onOpenLightbox={(keys, idx) => setLightbox({ keys, idx })}
                    onStartEdit={() => {
                      setEditingTurnKey(t.localKey);
                      setEditingDraft(t.userText);
                      setEditError(null);
                      setEditingBusy(false);
                    }}
                    onChangeEditingDraft={(val) => {
                      setEditingDraft(val);
                      if (editError) setEditError(null);
                    }}
                    onCancelEdit={() => {
                      setEditingTurnKey(null);
                      setEditingDraft("");
                      setEditError(null);
                    }}
                    onSaveEdit={() => void handleSaveEdit(t, turnIdx)}
                    onCopyUser={(announceCopied = false) => {
                      if (!t.userText) return;
                      void (async () => {
                        try {
                          if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
                          await navigator.clipboard.writeText(t.userText);
                          setCopiedUserKey(t.localKey);
                          haptics.light();
                          if (announceCopied) toast("Copied to clipboard", "success");
                          setTimeout(() => setCopiedUserKey((c) => (c === t.localKey ? null : c)), 1400);
                        } catch {
                          haptics.error();
                          if (announceCopied) toast("Couldn't copy", "error");
                          setSkippedNote("Couldn’t copy — press and hold the message to try again.");
                        }
                      })();
                    }}
                    onRetryTurn={() => void retryTurn(t)}
                    onReuseFailed={() => reuseFailedTurn(t)}
                    onCancelDraft={() => void cancelDraft(t)}
                    onMarkSent={isIncognito ? undefined : handleMarkSentReply}
                    onMore={draftRunning || sending || preparing ? undefined : (tone, optionIndex) => void executeSend({
                      overrideText: "More like this",
                      overrideAttachments: [],
                      overrideQuote: null,
                      clearComposer: false,
                      overrideRefine: { sourceTurnId: t.id, tone, optionIndex },
                    })}
                    onPacingDone={() => liveReplyKeysRef.current.delete(t.localKey)}
                    onCopiedToast={() => toast("Copied to clipboard", "success")}
                  />
                ))}
                <AnimatePresence>
                  {(sending || pendingText) && !turns.some((x) => Boolean(pendingTurnId) && (x.localKey === pendingTurnId || x.id === pendingTurnId)) && (
                    <motion.article
                      key="pending-turn-fallback"
                      initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      aria-label="Assistant is responding"
                      style={{ marginBottom: 18, maxWidth: "65ch" }}
                    >
                      {pendingText && (!sending || pendingHasCompleteBubble) ? (
                        <AssistantBubbles
                          text={pendingText}
                          animateBubbles
                          prefersReducedMotion={prefersReducedMotion}
                          paceBubbles
                          streaming={sending}
                          onCopiedFromMenu={() => toast("Copied to clipboard", "success")}
                        />
                      ) : null}
                      {sending && !(pendingText && pendingHasCompleteBubble) && (() => {
                        const whisperBase = statusWhisperFor(pendingStatusCode) || "Thinking…";
                        const whisper = whisperBase ? (waitingSeconds >= 20 ? `${whisperBase} · ${waitingSeconds}s` : whisperBase) : null;
                        const typingLabel = whisper || humanStatusLabel(pendingStatusCode);
                        return (
                          <motion.div
                            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
                            animate={{ opacity: 1, scale: 1 }}
                            transition={{ duration: 0.14 }}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 8,
                              marginTop: 0,
                              backgroundColor: "#FDFAF5",
                              border: "1px solid rgba(26, 18, 8, 0.09)",
                              borderRadius: "18px 18px 18px 5px",
                              padding: "7px 13px",
                            }}
                          >
                            <TypingDots label={typingLabel} />
                            {whisper && (
                              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>{whisper}</span>
                            )}
                          </motion.div>
                        );
                      })()}
                    </motion.article>
                  )}
                </AnimatePresence>
              </div>
            )}
            <AnimatePresence>
              {showJump && !loadingThread && !threadError && turns.length > 0 && (
                <motion.div
                  key="jump-latest"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  style={{ position: "sticky", bottom: 10, zIndex: 20, display: "flex", justifyContent: "flex-end", pointerEvents: "none" }}
                >
                  <button
                    type="button"
                    onClick={() => scrollToBottom()}
                    className="cursor-pointer inline-flex items-center gap-1.5"
                    style={{ pointerEvents: "auto", height: 44, padding: "0 16px", borderRadius: 999, border: "1px solid rgba(26, 18, 8, 0.12)", backgroundColor: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", boxShadow: "0 4px 16px rgba(26,18,8,0.12), 0 1px 2px rgba(26,18,8,0.05)" }}
                  >
                    <ArrowDown size={14} /> {pendingNewCount > 0 ? (pendingNewCount === 1 ? "1 new message" : `${pendingNewCount} new messages`) : "Latest"}
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {(memoryNotice || backgroundNotice || attachmentNotice || restorePrompt) && (
            <div style={{ maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined, padding: isDesktop ? "0 24px 4px" : "0 16px 4px", display: "flex", flexDirection: "column", gap: 6 }}>
              {memoryNotice && (
                <div role="status" className="flex items-center gap-2" style={{ backgroundColor: "#FBF7F0", border: "1px solid #E8E0D4", borderRadius: 12, padding: "8px 10px" }}>
                  <Brain size={14} color="#C8522A" className="shrink-0" aria-hidden="true" />
                  <span style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.72)" }}>{memoryNotice}</span>
                  <button type="button" onClick={() => navigate("/settings/memory")} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#1A1208" }}>
                    Open Memory
                  </button>
                  <button type="button" onClick={() => setMemoryNotice(null)} aria-label="Dismiss memory notice" className="cursor-pointer shrink-0 flex items-center justify-center" style={{ width: 32, height: 32, border: "none", background: "none", color: "rgba(26,18,8,0.5)" }}>
                    <X size={14} />
                  </button>
                </div>
              )}
              {backgroundNotice && (
                <div role="status" className="flex items-center gap-2" style={{ backgroundColor: "#FBF7F0", border: "1px solid #E8E0D4", borderRadius: 12, padding: "8px 10px" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 700, lineHeight: 1.4, color: "#1A1208", margin: 0 }}>{backgroundNotice.title}</p>
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.72)", margin: 0 }}>{backgroundNotice.text}</p>
                  </div>
                  {backgroundNotice.threadId && (
                    <button
                      type="button"
                      onClick={() => {
                        const tid = backgroundNotice.threadId;
                        setBackgroundNotice(null);
                        if (tid) navigate(`/chat/${tid}`);
                      }}
                      className="cursor-pointer shrink-0"
                      style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#1A1208" }}
                    >
                      Open
                    </button>
                  )}
                  <button type="button" onClick={() => setBackgroundNotice(null)} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.55)" }}>
                    Dismiss
                  </button>
                </div>
              )}
              {restorePrompt && (
                <div role="status" className="flex items-center gap-2 flex-wrap" style={{ backgroundColor: "#FBF7F0", border: "1px solid #E8E0D4", borderRadius: 12, padding: "8px 10px" }}>
                  <span style={{ flex: 1, minWidth: 140, fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.72)" }}>Replace your current draft with this message?</span>
                  <button type="button" onClick={() => restoreFailedTurn(restorePrompt)} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600 }}>
                    Replace
                  </button>
                  <button type="button" onClick={() => setRestorePrompt(null)} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.55)" }}>
                    Keep draft
                  </button>
                </div>
              )}
              {attachmentNotice && (
                <div role="status" className="flex items-center gap-2" style={{ backgroundColor: "#FBF7F0", border: "1px solid #E8E0D4", borderRadius: 12, padding: "8px 10px" }}>
                  <span style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.72)" }}>{attachmentNotice}</span>
                  <button type="button" onClick={() => setAttachmentNotice(null)} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "rgba(26,18,8,0.55)" }}>
                    Dismiss
                  </button>
                </div>
              )}
            </div>
          )}

          <div style={{ maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined, padding: isDesktop ? "6px 20px" : "4px 10px", paddingBottom: "calc(6px + env(safe-area-inset-bottom))" }}>
            <ChatComposer key={composerKey}
              pickerRef={pickerRef}
              draft={draft}
              onDraftChange={setDraft}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
              sending={sending}
              preparing={preparing || loadingThread || Boolean(threadError)}
              onSend={() => void doSend()}
              onStop={handleStop}
              quoteReply={quoteReply}
              onClearQuote={() => applyQuoteReply(null)}
              refineLabel={refine?.label || null}
              onClearRefine={() => applyRefine(null)}
              textareaRef={textareaRef}
              skippedNote={skippedNote}
              onSkippedNoteChange={setSkippedNote}
              droppedFiles={droppedFiles}
              onDroppedFilesHandled={() => setDroppedFiles(null)}
            />
          </div>
        </div>
      </div>

      {!isDesktop && (
        <ThreadDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          threads={threads}
          activeId={activeThreadId}
          hasMore={Boolean(threadsCursor)}
          onLoadMore={() => void loadThreads(threadsCursor)}
          loading={threadsLoading}
          error={threadsError}
          onRetry={() => void loadThreads(threadsErrorCursorRef.current)}
          onOpenThread={(id) => { setDrawerOpen(false); navigate(`/chat/${id}`); }}
          onNewChat={() => { setDrawerOpen(false); navigate("/chat"); }}
          onNewIncognito={() => { setDrawerOpen(false); handleNewIncognito(); }}
          onRename={async (id, t) => {
            await renameThread(id, t);
            applyThreadTitle(id, t, { manual: true });
          }}
          onDelete={async (id) => {
            setDeletingId(id);
            try {
              await deleteThread(id);
              if (authUser?.uid) clearCachedThread(authUser.uid, id);
              setThreads((p) => p.filter((x) => x.id !== id));
              setActiveThread((a) => (a && a.id === id ? null : a));
              if (activeThreadId === id) navigate("/chat");
            } finally {
              setDeletingId(null);
            }
          }}
          deletingId={deletingId}
        />
      )}

      <ThreadContextModal
        open={Boolean(editingThreadNote && activeThreadId)}
        draft={threadNoteDraft}
        initial={threadNoteInitial}
        busy={threadNoteBusy}
        error={threadNoteError}
        onChangeDraft={(next) => {
          setThreadNoteDraft(next);
          if (threadNoteError) setThreadNoteError(null);
        }}
        onSave={() => void saveThreadNote()}
        onClose={closeThreadNote}
      />

      <LeaveIncognitoModal
        open={leaveModalOpen}
        restart={leaveModalRestart}
        onCancel={cancelLeaveConfirm}
        onConfirm={confirmLeave}
      />

      <ChatLightboxModal
        lightbox={lightbox}
        onChangeIndex={(idx) => setLightbox((cur) => (cur ? { ...cur, idx } : null))}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}

export function useSignOutClear() {
  const { signOut } = useAppContext();
  return signOut;
}
void useSignOutClear;
