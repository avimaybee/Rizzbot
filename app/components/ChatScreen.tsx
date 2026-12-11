import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useNavigate, useParams } from "react-router";
import { ArrowDown, Brain, Check, ChevronLeft, ChevronRight, Copy, ImagePlus, Lock, Menu, Mic, MoreHorizontal, NotebookPen, Pencil, Plus, Reply, Search, SquarePen, Trash2, X } from "lucide-react";
import { useAppContext } from "../app-context";
import {
  abortTurn,
  createThread,
  deleteThread,
  getThread,
  listThreads,
  newThreadId,
  newTurnId,
  renameThread,
  rewindThread,
  updateThreadNote,
  uploadChatImages,
  type ChatThreadSummary,
  type ChatRef,
  type ChatTurnWire,
  type ReplyQuote,
} from "../../services/chatApi";
import { reconcileTurn, sendChatTurn, type SendTurnInput, type StreamCallbacks } from "../../services/chatStream";
import { triggerPassiveVoiceLearning } from "../../services/voiceLearningService";
import { ChatComposer, type ComposerAttachment } from "./chat/ChatComposer";
import { ThreadDrawer } from "./chat/ThreadDrawer";
import { ChatReplyCard } from "./quick/ChatReplyCard";
import { R2Image } from "./ui/R2Image";
import { TabBar } from "./TabBar";
import { haptics } from "../utils/haptics";

interface ChatScreenProps {
  incognito?: boolean;
}

type UiTurn = ChatTurnWire & {
  localKey: string;
  failedCode?: string;
  localImages?: ComposerAttachment[];
  draftStartedAt?: number;
  pendingUpload?: ComposerAttachment[];
};

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function SwipeReplyWrap({
  onQuote,
  children,
}: {
  onQuote: () => void;
  children: React.ReactNode;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number; active: boolean; locked: boolean; firedHaptic: boolean; lastDx: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!e.isPrimary || e.button > 0) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
    startRef.current = { x: e.clientX, y: e.clientY, active: true, locked: false, firedHaptic: false, lastDx: 0 };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const st = startRef.current;
    if (!st || !st.active) return;
    const diffX = e.clientX - st.x;
    const diffY = e.clientY - st.y;
    if (!st.locked) {
      if (Math.abs(diffY) > 10 && Math.abs(diffY) > Math.abs(diffX)) {
        st.active = false;
        return;
      }
      if (diffX > 10 && diffX > Math.abs(diffY) * 1.25) {
        st.locked = true;
        setDragging(true);
      } else {
        return;
      }
    }
    const clamped = Math.max(0, Math.min(68, diffX * 0.65));
    st.lastDx = clamped;
    if (clamped >= 44 && !st.firedHaptic) {
      st.firedHaptic = true;
      haptics.light();
    }
    setDx(clamped);
  };

  const finish = () => {
    const st = startRef.current;
    startRef.current = null;
    if (st && st.lastDx >= 44 && st.locked) {
      onQuote();
    }
    setDragging(false);
    setDx(0);
  };

  const progress = Math.min(1, dx / 44);

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      style={{ position: "relative", touchAction: "pan-y" }}
    >
      {dx > 4 && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: 2,
            top: "50%",
            transform: `translateY(-50%) scale(${0.7 + progress * 0.35})`,
            opacity: progress,
            width: 30,
            height: 30,
            borderRadius: 15,
            backgroundColor: progress >= 1 ? "#C8522A" : "#EAD7CA",
            color: progress >= 1 ? "#fff" : "#9E3B1A",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <Reply size={14} />
        </div>
      )}
      <div
        style={{
          transform: `translateX(${dx}px)`,
          transition: dragging ? "none" : "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

function splitAssistantBubbles(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Lightweight safe inline emphasis (**bold**, *italic*) so markdown symbols don't leak raw. */
function renderInlineText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*)/g);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx} style={{ fontWeight: 700 }}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

function AssistantBubbles({
  text,
  hasCard,
  settled,
  createdAt,
  onQuote,
  animateBubbles,
  prefersReducedMotion,
}: {
  text: string;
  hasCard?: boolean;
  settled?: boolean;
  createdAt?: string;
  onQuote?: (quotedText: string) => void;
  animateBubbles?: boolean;
  prefersReducedMotion?: boolean | null;
}) {
  const bubbles = splitAssistantBubbles(text);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  if (!bubbles.length) return null;

  const handleCopyBubble = async (chunk: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(chunk);
      setCopiedIdx(idx);
      haptics.light();
      window.setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1400);
    } catch { /* ignore */ }
  };

  const ts = formatShortTime(createdAt);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3, marginBottom: hasCard ? 10 : 0 }}>
      {bubbles.map((chunk, i) => {
        const isFirst = i === 0;
        const isLast = i === bubbles.length - 1;
        const radius =
          bubbles.length === 1
            ? "18px 18px 18px 5px"
            : isFirst
              ? "18px 18px 18px 6px"
              : isLast
                ? "6px 18px 18px 5px"
                : "6px 18px 18px 6px";
        const row = (
          <div className="flex items-end gap-1.5 max-w-full">
            <div
              style={{
                maxWidth: "85%",
                width: "fit-content",
                backgroundColor: "#FDFAF5",
                border: "1px solid rgba(26, 18, 8, 0.09)",
                borderRadius: radius,
                padding: "8.5px 13px",
                overflowWrap: "anywhere",
              }}
            >
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15.5, lineHeight: 1.46, letterSpacing: "-0.005em", color: "#1A1208", whiteSpace: "pre-wrap", margin: 0 }}>
                {renderInlineText(chunk)}
              </p>
            </div>
            {settled && (
              <div className="flex items-center gap-0.5 shrink-0 mb-0.5">
                <button
                  type="button"
                  onClick={() => void handleCopyBubble(chunk, i)}
                  aria-label="Copy message"
                  title="Copy"
                  className="cursor-pointer flex items-center justify-center rounded-full transition-colors hover:bg-[#EFE6DA]"
                  style={{ width: 26, height: 26, border: "none", background: "none", color: copiedIdx === i ? "#58745A" : "rgba(26,18,8,0.34)" }}
                >
                  {copiedIdx === i ? <Check size={13} /> : <Copy size={13} />}
                </button>
                {onQuote && (
                  <button
                    type="button"
                    onClick={() => onQuote(chunk)}
                    aria-label={`Reply to this message: ${chunk.slice(0, 60)}`}
                    title="Reply"
                    className="hidden sm:flex opacity-0 group-hover/bubble:opacity-100 focus-visible:opacity-100 cursor-pointer items-center justify-center rounded-full transition-opacity hover:bg-[#EFE6DA]"
                    style={{ width: 26, height: 26, border: "none", background: "none", color: "rgba(26,18,8,0.42)" }}
                  >
                    <Reply size={13} />
                  </button>
                )}
              </div>
            )}
          </div>
        );
        return (
          <motion.div
            key={i}
            initial={animateBubbles && !prefersReducedMotion ? { opacity: 0, y: 5 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="group/bubble"
            style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", width: "100%" }}
          >
            {settled && onQuote ? (
              <SwipeReplyWrap onQuote={() => onQuote(chunk)}>{row}</SwipeReplyWrap>
            ) : (
              row
            )}
          </motion.div>
        );
      })}
      {settled && !hasCard && ts && (
        <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, color: "rgba(26,18,8,0.35)", marginTop: 1, marginLeft: 4 }}>
          {ts}
        </span>
      )}
    </div>
  );
}

function statusWhisperFor(code: string): string | null {
  if (code === "uploading") return "Uploading…";
  if (code === "drafting") return "Writing options…";
  if (code === "refining") return "Reworking…";
  if (code === "reading") return "Reading screenshots…";
  return null;
}

function TypingDots({ label }: { label?: string }) {
  return (
    <span
      aria-label={label || "Typing"}
      style={{ display: "inline-flex", alignItems: "center", gap: 5, height: 22, padding: "2px 0" }}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            backgroundColor: "rgba(26,18,8,0.4)",
            animation: "rizzbot-dot 1.2s ease-in-out infinite",
            animationDelay: `${i * 0.18}s`,
          }}
        />
      ))}
    </span>
  );
}

export function ChatScreen({ incognito }: ChatScreenProps) {
  const { threadId: routeThreadId } = useParams();
  const navigate = useNavigate();
  const { authUser, signOut, appSettings, applyLearnedProfile } = useAppContext();
  const isIncognito = Boolean(incognito);

  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [threadsCursor, setThreadsCursor] = useState<string | null>(null);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeThread, setActiveThread] = useState<ChatThreadSummary | null>(null);
  const [turns, setTurns] = useState<UiTurn[]>([]);
  const [turnsCursor, setTurnsCursor] = useState<string | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [threadReload, setThreadReload] = useState(0);
  const olderLoadRef = useRef(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const draftBucketKey = isIncognito ? "__incognito__" : routeThreadId || "__new__";
  const draftsByThreadRef = useRef<Record<string, string>>({});
  const [draft, setDraftState] = useState("");
  const setDraft = useCallback((value: string) => {
    draftsByThreadRef.current[draftBucketKey] = value;
    setDraftState(value);
  }, [draftBucketKey]);

  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [skippedNote, setSkippedNote] = useState<string | null>(null);
  const [refine, setRefine] = useState<{ sourceTurnId: string; tone?: string; optionIndex?: number; bubbleIndex?: number; label: string } | null>(null);
  const [quoteReply, setQuoteReply] = useState<ReplyQuote | null>(null);
  const [editingTurnKey, setEditingTurnKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [copiedUserKey, setCopiedUserKey] = useState<string | null>(null);
  const [selectedUserKey, setSelectedUserKey] = useState<string | null>(null);
  const [editingThreadNote, setEditingThreadNote] = useState(false);
  const [threadNoteDraft, setThreadNoteDraft] = useState("");

  const [sending, setSending] = useState(false);
  const [waitingSeconds, setWaitingSeconds] = useState(0);
  const [pendingText, setPendingText] = useState("");
  const [pendingStatusCode, setPendingStatusCode] = useState("");
  const [pendingTurnId, setPendingTurnId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [showJump, setShowJump] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState<(() => void) | null>(null);
  const [lightbox, setLightbox] = useState<{ keys: string[]; idx: number } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  const dragDepthRef = useRef(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const backgroundStreamsRef = useRef(new Map<string, AbortController>());
  const viewAliveRef = useRef(true);
  const activeSendInfoRef = useRef<{ threadId?: string; turnId: string; isIncognito: boolean } | null>(null);
  const lastVoiceLearnRef = useRef<number>(0);
  const candidateIds = useRef<{ threadId: string; turnId: string } | null>(null);
  const routeUidRef = useRef<string | null>(null);
  // Prevents navigate(`/chat/${tid}`) after sending the first turn from refetching D1 and wiping the live reply (StrictMode-safe)
  const createdInViewRef = useRef<string | null>(null);
  const latestTitlesRef = useRef<Record<string, string>>({});
  const activeThreadId = activeThread?.id || (!isIncognito ? routeThreadId || null : null);
  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = activeThreadId;
  const isDesktop = useIsDesktop();
  const prefersReducedMotion = useReducedMotion();

  const incognitoSession = useRef(`inc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);

  const hasContent = turns.length > 0 || draft.trim().length > 0 || attachments.length > 0 || sending;

  const applyThreadTitle = useCallback((tid: string, nextTitle: string) => {
    const clean = nextTitle.trim();
    if (!clean) return;
    latestTitlesRef.current[tid] = clean;
    setActiveThread((a) => (a && a.id === tid ? { ...a, title: clean } : a));
    setThreads((p) => p.map((th) => (th.id === tid ? { ...th, title: clean } : th)));
  }, []);

  useEffect(() => {
    setWaitingSeconds(0);
    if (!sending) return;
    const started = Date.now();
    const timer = window.setInterval(() => setWaitingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [sending, pendingTurnId]);

  // Load thread list (regular only)
  const loadThreads = useCallback(async (cursor?: string | null) => {
    if (isIncognito || !authUser) return;
    setThreadsLoading(true);
    try {
      const res = await listThreads(cursor || undefined);
      const patched = res.threads.map((th) => {
        const fresher = latestTitlesRef.current[th.id];
        return fresher && th.title === "New chat" ? { ...th, title: fresher } : th;
      });
      setThreads((prev) => (cursor ? [...prev, ...patched] : patched));
      setThreadsCursor(res.nextCursor);
    } catch { /* keep */ } finally { setThreadsLoading(false); }
  }, [isIncognito, authUser]);

  useEffect(() => {
    if (!isIncognito && authUser) void loadThreads(null);
  }, [isIncognito, authUser, loadThreads]);

  // Restore unfinished draft per thread + auto-focus on desktop thread open
  useEffect(() => {
    setDraftState(draftsByThreadRef.current[draftBucketKey] || "");
    setQuoteReply(null);
    setEditingTurnKey(null);
    setEditingThreadNote(false);
    if (typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [draftBucketKey]);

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
    if (isIncognito) {
      createdInViewRef.current = null;
      setActiveThread(null);
      setTurns([]);
      setThreadError(null);
      setLoadingThread(false);
      setSending(false);
      setPendingText("");
      setPendingStatusCode("");
      setPendingTurnId(null);
      setRefine(null);
      setSkippedNote(null);
      return;
    }
    olderLoadRef.current = false;
    setLoadingOlder(false);
    const tid = routeThreadId;
    if (!tid) {
      createdInViewRef.current = null;
      setActiveThread(null);
      setTurns([]);
      setTurnsCursor(null);
      setThreadError(null);
      setLoadingThread(false);
      setSending(false);
      setPendingText("");
      setPendingStatusCode("");
      setPendingTurnId(null);
      setRefine(null);
      setSkippedNote(null);
      candidateIds.current = null;
      return;
    }
    // Just created this thread from /chat during an active first-turn send — keep live optimistic/streaming state
    if (createdInViewRef.current === tid) {
      setLoadingThread(false);
      return;
    }
    createdInViewRef.current = null;
    if (!authUser) return;
    let alive = true;
    setSending(false);
    setPendingText("");
    setPendingStatusCode("");
    setPendingTurnId(null);
    setRefine(null);
    setSkippedNote(null);
    setActiveThread(null);
    setTurns([]);
    setAttachments([]);
    setLoadingThread(true);
    setThreadError(null);
    getThread(tid)
      .then((res) => {
        if (!alive) return;
        setActiveThread(res.thread);
        setTurns((res.turns || []).map((t) => ({ ...t, status: t.status === "expired" ? "failed" : t.status, localKey: t.id })));
        setTurnsCursor(res.nextCursor || null);
        requestAnimationFrame(() => scrollToBottom(false));
      })
      .catch((e: any) => {
        if (!alive) return;
        if (e?.message === "not_found") setThreadError("This chat isn’t available.");
        else setThreadError("Couldn’t load this chat.");
      })
      .finally(() => { if (alive) setLoadingThread(false); });
    return () => { alive = false; };
  }, [isIncognito, routeThreadId, authUser, threadReload]);

  useEffect(() => {
    viewAliveRef.current = true;
    return () => {
      viewAliveRef.current = false;
      turnAbortRef.current?.abort();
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

  // Hide the mobile nav while the software keyboard is open
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      try { setKeyboardOpen(window.innerHeight - vv.height > 150); } catch { /* ignore */ }
    };
    vv.addEventListener("resize", onResize);
    return () => vv.removeEventListener("resize", onResize);
  }, []);

  // Track route uid to disregard late incognito events
  useEffect(() => {
    routeUidRef.current = `${isIncognito ? "inc" : routeThreadId || "new"}:${authUser?.uid || ""}`;
  }, [isIncognito, routeThreadId, authUser?.uid]);

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    } catch { el.scrollTop = el.scrollHeight; }
    followRef.current = true;
    setShowJump(false);
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    followRef.current = nearBottom;
    setShowJump(!nearBottom && turns.length > 0);
    setSelectedUserKey((cur) => (cur ? null : cur));
  };

  useEffect(() => {
    if (followRef.current) {
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    }
  }, [turns, pendingText, sending]);

  const guardIncognitoLeave = (fn: () => void) => {
    if (isIncognito && hasContent) setLeaveConfirm(() => fn);
    else fn();
  };

  const streamTurn = async (input: SendTurnInput, callbacks: StreamCallbacks) => {
    const controller = turnAbortRef.current;
    const localKey = input.turnId;
    if (!controller || !localKey) return;
    backgroundStreamsRef.current.set(localKey, controller);
    const ownsStream = () => backgroundStreamsRef.current.get(localKey) === controller;
    const route = routeUidRef.current;
    const visible = () => viewAliveRef.current && (input.mode === "incognito" ? routeUidRef.current === route : activeThreadIdRef.current === input.threadId);
    let background = false;
    let text = "";
    const backgroundError = (code: string, message: string) => {
      if (!ownsStream()) return;
      backgroundStreamsRef.current.delete(localKey);
      if (!visible()) return;
      setTurns((previous) => previous.map((turn) => turn.localKey === localKey ? { ...turn, status: "draft_failed", assistantText: text || turn.assistantText, failedCode: code } : turn));
      setAnnounce(message);
    };
    try {
      await sendChatTurn(input, {
        ...callbacks,
        onAccepted: (id) => { if (ownsStream() && turnAbortRef.current === controller) callbacks.onAccepted?.(id); },
        onDraftStarted: (turn, reconnecting) => {
          if (!ownsStream()) return;
          background = true;
          text = turn.assistantText || text;
          if (reconnecting) backgroundStreamsRef.current.delete(localKey);
          else backgroundStreamsRef.current.set(localKey, controller);
          if (!visible()) return;
          setTurns((previous) => previous.map((existing) => existing.localKey === localKey ? { ...existing, assistantText: text, status: "drafting", draftStartedAt: Date.now() } : existing));
          if (turnAbortRef.current === controller) {
            turnAbortRef.current = null;
            activeSendInfoRef.current = null;
            setSending(false);
            setPendingText("");
            setPendingTurnId(null);
            setPendingStatusCode("");
          }
          setAnnounce("Options are generating. You can keep chatting.");
          if (input.mode === "regular") void loadThreads(null);
        },
        onStatus: (code, message) => { if (!background && ownsStream() && turnAbortRef.current === controller) callbacks.onStatus?.(code, message); },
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
          if (!visible()) return;
          setTurns((previous) => previous.map((existing) => existing.localKey === localKey ? { ...existing, ...turn, localKey, status: "complete", pendingUpload: undefined } : existing));
          if (title && input.threadId) applyThreadTitle(input.threadId, title);
          if (turn.memoryNotice) setSkippedNote(turn.memoryNotice);
          setAnnounce("Your options are ready");
          haptics.success();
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
    clearComposer?: boolean;
  }) => {
    if (sending || preparing || activeSendInfoRef.current || turns.some((turn) => turn.status === "pending") || loadingThread || threadError) return;
    const text = params?.overrideText ?? draft;
    const localAttachments = params?.overrideAttachments ?? [...attachments];
    const preservedKeys = params?.preservedKeys ?? [];
    const activeQuote = params?.overrideQuote !== undefined ? params.overrideQuote : quoteReply;
    const activeRefine = params?.overrideRefine ? { ...params.overrideRefine, label: "Selected reply" } : params?.overrideText !== undefined ? null : refine;
    const clearComposer = params?.clearComposer ?? true;

    if (!text.trim() && localAttachments.length === 0 && preservedKeys.length === 0) return;
    if (text.length > 12_000) { setSkippedNote("Message is over 12,000 characters."); return; }

    const myUid = authUser?.uid || "";
    const myRoute = `${isIncognito ? "inc" : params?.overrideThreadId || routeThreadId || "new"}:${myUid}`;
    const ctrl = new AbortController();
    turnAbortRef.current?.abort();
    turnAbortRef.current = ctrl;

    followRef.current = true;
    setSelectedUserKey(null);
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
          const arr: Array<{ role: "user" | "assistant"; text: string; cardSummary?: string; replyQuote?: ReplyQuote }> = [];
          if (t.userText) arr.push({ role: "user", text: t.userText, ...(t.replyQuote ? { replyQuote: t.replyQuote } : {}) });
          const cSum = t.card ? summarizeIncCard(t.card) : t.status === "drafting" ? "[Reply options for this message are still generating in the background.]" : "";
          if (t.assistantText || cSum) arr.push({ role: "assistant", text: t.assistantText || "(reply card)", ...(cSum ? { cardSummary: cSum } : {}) });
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
          action: activeRefine ? "refine" : undefined,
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
            draftInProgress: turns.some((turn) => turn.status === "drafting"),
            text,
            images: imgs,
            priorTurns: prior,
            sessionId: incognitoSession.current,
            replyQuote: activeQuote || undefined,
            ref: activeRefine ? { sourceTurnId: activeRefine.sourceTurnId, tone: activeRefine.tone, optionIndex: activeRefine.optionIndex, bubbleIndex: activeRefine.bubbleIndex, card: incHistory.find((turn) => turn.id === activeRefine.sourceTurnId)?.card } : undefined,
            action: activeRefine ? "refine" : undefined,
          },
          {
            signal: ctrl.signal,
            onAccepted: () => { setPendingTurnId(turnKey); },
            onStatus: (c) => { if (routeUidRef.current !== myRoute) return; setPendingStatusCode(c); },
            onDelta: (t) => { if (routeUidRef.current !== myRoute) return; setPendingText((p) => p + t); },
            onDone: (turn) => {
              if (routeUidRef.current !== myRoute) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              setTurns((p) => p.map((x) => (x.localKey === turnKey ? { ...x, assistantText: turn.assistantText || "", card: turn.card, status: "complete", id: turn.id || turnKey, createdAt: x.createdAt || new Date().toISOString() } : x)));
              setPendingText("");
              setPendingTurnId(null);
              setSending(false);
              setRefine(null);
              setAnnounce("Reply ready");
              haptics.success();
            },
            onError: (c, m) => {
              if (routeUidRef.current !== myRoute) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              setTurns((p) => p.map((x) => (x.localKey === turnKey ? { ...x, status: "failed", failedCode: c } : x)));
              setPendingText("");
              setPendingTurnId(null);
              setSending(false);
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
      const actionPayload = activeRefine ? "refine" : undefined;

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
          setActiveThread(created.thread);
        } catch {
          setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: "upstream", pendingUpload: localAttachments } : x)));
          setSending(false);
          setPendingTurnId(null);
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
          setPreparing(false);
          setSending(false);
          setPendingTurnId(null);
          turnAbortRef.current = null;
          activeSendInfoRef.current = null;
          setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: "upload", pendingUpload: localAttachments } : x)));
          setAnnounce("Couldn’t upload images. Tap retry on the message.");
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
          onDelta: (t) => { if (activeThreadIdRef.current !== threadId) return; setPendingText((p) => p + t); },
          onDone: (turn, updatedTitle) => {
            if (activeThreadIdRef.current !== threadId) return;
            turnAbortRef.current = null;
            activeSendInfoRef.current = null;
            setTurns((p) => {
              const found = p.some((x) => x.localKey === turnId);
              if (!found) {
                return [...p, { id: turn.id || turnId, localKey: turnId, threadId, userText: turn.userText ?? text, attachments: turn.attachments ?? keys, replyQuote: turn.replyQuote ?? (activeQuote || undefined), assistantText: turn.assistantText || "", card: turn.card, status: "complete", attempt: turn.attempt, createdAt: new Date().toISOString() }];
              }
              return p.map((x) => (x.localKey === turnId ? { ...x, userText: turn.userText ?? text, attachments: turn.attachments ?? keys, replyQuote: turn.replyQuote ?? x.replyQuote, assistantText: turn.assistantText || "", card: turn.card, status: "complete", attempt: turn.attempt, pendingUpload: undefined } : x));
            });
            setSkippedNote(turn.memoryNotice || null);
            if (updatedTitle) {
              applyThreadTitle(threadId, updatedTitle);
            }
            setPendingText("");
            setPendingTurnId(null);
            setSending(false);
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
            setPendingText("");
            setSending(false);
            setAnnounce(message);
            if (code === "active") {
              setPendingStatusCode("checking");
              return;
            }
            setTurns((p) => p.map((x) => (x.localKey === turnId ? { ...x, status: "failed", failedCode: code } : x)));
            setPendingTurnId(null);
          },
        }
      );
    } catch {
      if (turnAbortRef.current !== ctrl) return;
      const aborted = ctrl.signal.aborted;
      turnAbortRef.current = null;
      activeSendInfoRef.current = null;
      setSending(false);
      setPreparing(false);
      setPendingText("");
      setPendingTurnId(null);
      if (aborted) {
        setTurns((p) => p.map((x) => (x.status === "pending" ? { ...x, status: "failed", failedCode: "aborted" } : x)));
        setAnnounce("Stopped.");
      } else {
        setTurns((p) => p.map((x) => (x.status === "pending" ? { ...x, status: "failed", failedCode: "upstream" } : x)));
        setAnnounce("Couldn’t finish that reply.");
      }
    }
  };

  const doSend = () => executeSend();

  const handleStop = () => {
    const info = activeSendInfoRef.current;
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;
    activeSendInfoRef.current = null;
    setSending(false);
    setPreparing(false);
    setPendingText("");
    setPendingTurnId(null);
    setAnnounce("Stopped.");
    if (info && !info.isIncognito && info.threadId && info.turnId) {
      setTurns((p) => p.map((x) => (x.localKey === info.turnId || x.id === info.turnId ? { ...x, status: "failed", failedCode: "aborted" } : x)));
      void abortTurn(info.threadId, info.turnId).catch(() => {});
    } else {
      setTurns((p) => p.map((x) => (x.status === "pending" ? { ...x, status: "failed", failedCode: "aborted" } : x)));
    }
  };

  const handleSaveEdit = async (turn: UiTurn, idx: number) => {
    const nextText = editingDraft.trim();
    if (!nextText && turn.attachments.length === 0) return;
    if (sending || preparing) return;
    setEditingTurnKey(null);
    setEditingDraft("");
    for (const removed of turns.slice(idx)) backgroundStreamsRef.current.get(removed.localKey)?.abort();
    const r2Keys = turn.attachments.filter((a) => a.startsWith("r2:") || a.startsWith("chat/"));
    if (isIncognito) {
      setTurns((p) => p.slice(0, idx));
      await executeSend({
        overrideText: nextText,
        overrideAttachments: turn.localImages || [],
        overrideQuote: turn.replyQuote || null,
        priorTurns: turns.slice(0, idx),
        clearComposer: false,
      });
      return;
    }
    const tid = activeThreadId;
    if (!tid) return;
    try {
      await rewindThread(tid, turn.id, { keepAnchorMedia: r2Keys.length > 0 });
      setTurns((p) => p.slice(0, idx));
      candidateIds.current = null;
      await executeSend({
        overrideText: nextText,
        overrideAttachments: [],
        preservedKeys: r2Keys,
        overrideQuote: turn.replyQuote || null,
        overrideThreadId: tid,
        clearComposer: false,
      });
    } catch {
      setSkippedNote("Couldn’t edit that message. Try again.");
    }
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
      setSending(true);
      setPendingText("");
      setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "pending" } : x)));
      setPendingTurnId(turn.id);

      try {
        if (!activeThread) {
          const created = await createThread({ id: tid, title: turn.userText.slice(0, 56) || "New chat" });
          if (ctrl.signal.aborted || turnAbortRef.current !== ctrl) return;
          setActiveThread(created.thread);
          activeThreadIdRef.current = tid;
        }
      } catch {
        turnAbortRef.current = null;
        activeSendInfoRef.current = null;
        setSending(false);
        setPendingTurnId(null);
        setTurns((p) => p.map((x) => x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: "upstream" } : x));
        return;
      }
      let keys = turn.attachments.filter((a) => a.startsWith("r2:") || a.startsWith("chat/"));
      if (turn.pendingUpload?.length) {
        setPreparing(true);
        setPendingStatusCode("uploading");
        try {
          keys = await uploadChatImages(tid, turn.id, turn.pendingUpload.map((a) => ({ id: a.id, data: a.data, mimeType: a.mimeType })));
          setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, attachments: keys, pendingUpload: undefined } : x)));
        } catch {
          setPreparing(false);
          setSending(false);
          setPendingTurnId(null);
          turnAbortRef.current = null;
          activeSendInfoRef.current = null;
          setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: "upload" } : x)));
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
            onDelta: (t) => { if (activeThreadIdRef.current !== tid) return; setPendingText((p) => p + t); },
            onDone: (done, updatedTitle) => {
              if (activeThreadIdRef.current !== tid) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, assistantText: done.assistantText || "", card: done.card, status: "complete", pendingUpload: undefined } : x)));
              setSkippedNote(done.memoryNotice || null);
              if (updatedTitle) {
                applyThreadTitle(tid, updatedTitle);
              }
              setPendingText(""); setSending(false); setPendingTurnId(null); setAnnounce("Reply ready");
              haptics.success();
            },
            onTitle: (nextTitle) => {
              applyThreadTitle(tid, nextTitle);
            },
            onError: (code, message) => {
              if (activeThreadIdRef.current !== tid) return;
              turnAbortRef.current = null;
              activeSendInfoRef.current = null;
              if (code === "active") {
                setSending(false);
                setPendingStatusCode("checking");
                return;
              }
              setSending(false); setPendingText(""); setPendingTurnId(null);
              setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: code } : x)));
              setAnnounce(message);
            },
          }
        );
      } catch {
        turnAbortRef.current = null;
        activeSendInfoRef.current = null;
        setSending(false); setPendingText(""); setPendingTurnId(null);
        setTurns((p) => p.map((x) => (x.localKey === turn.localKey ? { ...x, status: "failed", failedCode: ctrl.signal.aborted ? "aborted" : "upstream" } : x)));
      }
    } else if (isIncognito && (turn.status === "draft_failed" || latestFailed?.localKey === turn.localKey)) {
      const priorTurns = turns.slice(0, turns.findIndex((existing) => existing.localKey === turn.localKey));
      await executeSend({ overrideText: turn.userText, overrideTurnKey: turn.localKey, overrideRefine: turn.ref, priorTurns, clearComposer: false,
        overrideAttachments: turn.localImages || [],
        overrideQuote: turn.replyQuote || null });
    } else {
      if (!draft) setDraft(turn.userText);
      textareaRef.current?.focus();
    }
  };

  const reconcilePending = async () => {
    if (!pendingTurnId || isIncognito || !activeThreadId) return;
    setPendingStatusCode("checking");
    const saved = await reconcileTurn(activeThreadId, pendingTurnId);
    if (saved) {
      if (saved.status === "complete") {
        setTurns((p) => p.map((x) => (x.localKey === pendingTurnId ? { ...x, assistantText: saved.assistantText || "", card: saved.card, status: "complete" } : x)));
        setPendingText(""); setSending(false); setPendingTurnId(null); setAnnounce("Reply ready");
      } else if (saved.status === "pending") {
        setPendingStatusCode("checking");
      } else {
        setTurns((p) => p.map((x) => (x.localKey === pendingTurnId ? { ...x, status: "failed", failedCode: "upstream" } : x)));
        setPendingText(""); setSending(false); setPendingTurnId(null);
      }
    } else {
      setTurns((p) => p.map((x) => (x.localKey === pendingTurnId ? { ...x, status: "failed", failedCode: "upstream" } : x)));
      setPendingText(""); setSending(false); setPendingTurnId(null);
    }
  };

  useEffect(() => {
    if (isIncognito || loadingThread || !activeThreadId || turnAbortRef.current) return;
    const pending = turns.find((turn) => turn.status === "pending");
    if (!pending) return;
    let alive = true;
    const check = async () => {
      try {
        const saved = await reconcileTurn(activeThreadId, pending.id);
        if (!alive || !saved) return;
        if (saved.status !== "pending") {
          setTurns((previous) => previous.map((turn) => turn.id === pending.id
            ? { ...turn, ...saved, status: saved.status === "expired" ? "failed" : saved.status } : turn));
          setSending(false);
          setPendingTurnId(null);
          setPendingText("");
        }
      } catch { /* A later poll recovers temporary network failures. */ }
    };
    setSending(true);
    setPendingTurnId(pending.id);
    setPendingStatusCode("checking");
    void check();
    const timer = window.setInterval(check, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [turns, isIncognito, loadingThread, activeThreadId, sending]);

  const recoveringDraftIds = turns.filter((turn) => turn.status === "drafting" && !backgroundStreamsRef.current.has(turn.localKey)).map((turn) => turn.id).join(",");
  useEffect(() => {
    if (isIncognito || !activeThreadId || !recoveringDraftIds) return;
    let alive = true;
    const check = async () => {
      await Promise.all(recoveringDraftIds.split(",").map(async (id) => {
        try {
          const saved = await reconcileTurn(activeThreadId, id);
          if (!alive || !saved) return;
          setTurns((previous) => previous.map((turn) => turn.id === id ? { ...turn, ...saved, localKey: turn.localKey } : turn));
        } catch { /* Retry the persisted state on the next poll. */ }
      }));
    };
    void check();
    const timer = window.setInterval(check, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [recoveringDraftIds, isIncognito, activeThreadId]);

  const cancelDraft = async (turn: UiTurn) => {
    try {
      if (!isIncognito && activeThreadId) await abortTurn(activeThreadId, turn.id);
      backgroundStreamsRef.current.get(turn.localKey)?.abort();
      backgroundStreamsRef.current.delete(turn.localKey);
      setTurns((previous) => previous.map((existing) => existing.localKey === turn.localKey ? { ...existing, status: "draft_failed", failedCode: "aborted" } : existing));
      if (!isIncognito && activeThreadId) {
        const saved = await reconcileTurn(activeThreadId, turn.id);
        if (saved) setTurns((previous) => previous.map((existing) => existing.localKey === turn.localKey ? { ...existing, ...saved, localKey: existing.localKey, failedCode: saved.status === "complete" ? undefined : "aborted" } : existing));
      }
    } catch { setSkippedNote("Couldn’t stop those options. Try again."); }
  };

  const loadOlderMessages = async () => {
    const tid = activeThreadId;
    if (!tid || !turnsCursor || olderLoadRef.current) return;
    olderLoadRef.current = true;
    setLoadingOlder(true);
    const height = scrollRef.current?.scrollHeight || 0;
    const top = scrollRef.current?.scrollTop || 0;
    try {
      const result = await getThread(tid, { cursor: turnsCursor });
      if (activeThreadIdRef.current !== tid) return;
      followRef.current = false;
      setTurns((previous) => [...(result.turns || []).filter((turn) => !previous.some((existing) => existing.id === turn.id)).map((turn) => ({ ...turn, status: turn.status === "expired" ? "failed" : turn.status, localKey: turn.id })), ...previous]);
      setTurnsCursor(result.nextCursor || null);
      requestAnimationFrame(() => { if (scrollRef.current && activeThreadIdRef.current === tid) scrollRef.current.scrollTop = top + scrollRef.current.scrollHeight - height; });
    } catch { if (activeThreadIdRef.current === tid) setSkippedNote("Couldn’t load older messages. Try again."); }
    finally { if (activeThreadIdRef.current === tid) { olderLoadRef.current = false; setLoadingOlder(false); } }
  };

  const title = useMemo(() => {
    if (isIncognito) return "Incognito";
    if (activeThread?.title) return activeThread.title;
    return "New chat";
  }, [isIncognito, activeThread]);

  // First visit: full intro. After that (or incognito): one short line. Never persisted.
  const isFirstTimer = !isIncognito && !threadsLoading && threads.length === 0;
  const introText = isFirstTimer
    ? "hey, i'm kai.\n\ndrop screenshots of a chat if you want a straight read, or just tell me what's going on. when you need something to send, i'll put together options you can actually use.\n\nwhat's on your mind?"
    : "hey — drop a screenshot or tell me what's going on.";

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

  return (
    <div
      className="chat-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{ position: "relative", height: "100dvh", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)", backgroundColor: "#F5EFE6", paddingTop: "env(safe-area-inset-top)", paddingBottom: 0, paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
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
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208", margin: 0 }}>Drop screenshots to attach</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.55)", margin: 0 }}>PNG, JPEG, or WebP (up to 10 images)</p>
          </motion.div>
        )}
      </AnimatePresence>
      <style>{`
        @keyframes rizzbot-dot { 0%, 80%, 100% { opacity: 0.25; transform: translateY(0); } 40% { opacity: 0.9; transform: translateY(-2px); } }
      `}</style>
      <h1 className="sr-only">Chat</h1>
      <div aria-live="polite" className="sr-only">{announce}</div>

      <div style={{ display: "flex", minHeight: 0, flex: 1 }}>
        {isDesktop && !isIncognito && (
          <aside aria-label="Saved chats" style={{ flex: "0 0 256px", minWidth: 0, borderRight: "1px solid #E8E0D4", backgroundColor: "#FDFAF5", display: "flex", flexDirection: "column", minHeight: 0 }}>
            <DesktopThreadList
              threads={threads} activeId={activeThreadId} hasMore={Boolean(threadsCursor)}
              onLoadMore={() => void loadThreads(threadsCursor)} loading={threadsLoading}
              onOpen={(id) => guardIncognitoLeave(() => navigate(`/chat/${id}`))}
              onNew={() => guardIncognitoLeave(() => navigate("/chat"))}
              onNewIncognito={() => navigate("/chat/incognito")}
              onRename={async (id, t) => { await renameThread(id, t); await loadThreads(null); if (activeThread?.id === id) setActiveThread((a) => (a ? { ...a, title: t } : a)); }}
              onDelete={async (id) => {
                setDeletingId(id);
                try {
                  await deleteThread(id);
                  setThreads((p) => p.filter((x) => x.id !== id));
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
          <header style={{ position: "relative", minHeight: 52, display: "flex", alignItems: "center", gap: 6, padding: "6px 16px", borderBottom: "1px solid #E8E0D4", backgroundColor: "#F5EFE6", maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined }}>
            {!isDesktop && (
              <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Open chats" className="cursor-pointer flex items-center justify-center rounded-xl transition-colors hover:bg-[#EFE6DA]" style={{ width: 42, height: 42, border: "none", background: "none", color: "#1A1208" }}>
                <Menu size={20} />
              </button>
            )}
            {isIncognito ? (
              <>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full" style={{ backgroundColor: "#F5E8E0", border: "1px solid #E8E0D4" }}>
                  <Lock size={13} color="#A8401C" aria-hidden="true" />
                  <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 700, color: "#1A1208" }} aria-describedby="incognito-desc">Incognito</span>
                </span>
                <span className="flex-1" />
                <span id="incognito-desc" className="sr-only">Uses saved memory. This chat won’t be saved.</span>
                <button type="button" onClick={() => guardIncognitoLeave(() => navigate("/chat"))} aria-label="Close incognito chat" className="cursor-pointer transition-colors hover:bg-[#EFE6DA]" style={{ height: 40, padding: "0 14px", borderRadius: 12, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>
                  Close
                </button>
              </>
            ) : (
              <>
                <span className="truncate" title={title} style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>{title}</span>
                {!isDesktop && activeThreadId && (
                  <button
                    type="button"
                    onClick={() => navigate("/chat")}
                    aria-label="New chat"
                    className="cursor-pointer flex items-center justify-center rounded-xl transition-colors hover:bg-[#EFE6DA]"
                    style={{ width: 42, height: 42, border: "none", background: "none", color: "#1A1208" }}
                  >
                    <SquarePen size={18} />
                  </button>
                )}
                {activeThreadId && (
                  <ThreadOverflowMenu
                    onRename={async (t) => {
                      if (activeThreadId) {
                        await renameThread(activeThreadId, t);
                        setActiveThread((a) => (a ? { ...a, title: t } : a));
                        void loadThreads(null);
                      }
                    }}
                    onOpenNote={() => {
                      setThreadNoteDraft(activeThread?.context_note || "");
                      setEditingThreadNote(true);
                    }}
                    onDelete={async () => { if (activeThreadId) { await deleteThread(activeThreadId); navigate("/chat"); } }}
                    currentTitle={title}
                  />
                )}
              </>
            )}
          </header>

          {!isIncognito && activeThread?.context_note?.trim() && (
            <div style={{ borderBottom: "1px solid #EAE0D2", backgroundColor: "#FBF7F0", padding: "6px 16px" }}>
              <button
                type="button"
                onClick={() => {
                  setThreadNoteDraft(activeThread.context_note || "");
                  setEditingThreadNote(true);
                }}
                title="Edit thread note"
                className="cursor-pointer w-full flex items-center gap-2 text-left max-w-[680px] mx-auto hover:opacity-80"
                style={{ background: "none", border: "none", padding: 0 }}
              >
                <NotebookPen size={13} color="#C8522A" className="shrink-0" />
                <span className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.68)" }}>
                  <strong style={{ fontWeight: 600, color: "#9E3B1A" }}>Note:</strong> {activeThread.context_note}
                </span>
              </button>
            </div>
          )}

          <div ref={scrollRef} onScroll={onScroll} onClick={() => setSelectedUserKey((cur) => (cur ? null : cur))} role="log" aria-label="Conversation" style={{ flex: 1, overflowY: "auto", padding: isDesktop ? "18px 24px" : "14px 16px", maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined }}>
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
              <div style={{ paddingTop: 44, paddingBottom: 24, maxWidth: 560, margin: "0 auto", width: "100%" }}>
                {!threadsLoading || isIncognito ? (
                  <>
                    <AssistantBubbles text={introText} />
                    {isIncognito && (
                      <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.45)", marginTop: 10 }}>
                        Off the record — nothing in this chat gets saved.
                      </p>
                    )}
                  </>
                ) : null}
              </div>
            ) : (
              <div>
                {turnsCursor && (
                  <button type="button" onClick={() => void loadOlderMessages()} disabled={loadingOlder} className="cursor-pointer w-full mb-3 transition-colors hover:bg-[#EFE6DA]" style={{ height: 40, borderRadius: 12, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "rgba(26,18,8,0.65)" }}>
                    {loadingOlder ? "Loading…" : "Load older messages"}
                  </button>
                )}
                {turns.map((t, turnIdx) => {
                  const isEditingThis = editingTurnKey === t.localKey;
                  const userTs = formatShortTime(t.createdAt);
                  const quoteUser = () => {
                    const snippet = t.userText.trim() || (t.attachments.length ? `Screenshot${t.attachments.length > 1 ? "s" : ""}` : "");
                    if (!snippet) return;
                    setQuoteReply({ author: "You", text: snippet.slice(0, 400), turnId: t.id });
                    textareaRef.current?.focus();
                  };
                  const quoteAssistantBubble = (chunk: string) => {
                    const snippet = chunk.trim();
                    if (!snippet) return;
                    setQuoteReply({ author: "Kai", text: snippet.slice(0, 400), turnId: t.id });
                    textareaRef.current?.focus();
                  };
                  const snapOnImageLoad = () => {
                    if (followRef.current && scrollRef.current) {
                      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                    }
                  };
                  return (
                    <motion.article
                      key={t.localKey}
                      initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      style={{ marginBottom: 14 }}
                    >
                      {isEditingThis ? (
                        <motion.div
                          initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.97 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                          className="flex justify-end mb-2.5"
                        >
                          <div
                            style={{
                              width: "min(92%, 480px)",
                              backgroundColor: "#FDFAF5",
                              border: "1.5px solid #C8522A",
                              borderRadius: 18,
                              padding: 12,
                              boxShadow: "0 4px 16px rgba(26,18,8,0.08)",
                            }}
                          >
                            <textarea
                              autoFocus
                              value={editingDraft}
                              onChange={(e) => setEditingDraft(e.target.value)}
                              rows={3}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") { setEditingTurnKey(null); setEditingDraft(""); return; }
                                if (e.nativeEvent.isComposing) return;
                                const isFinePointer = window.matchMedia("(pointer: fine)").matches;
                                if (e.key === "Enter" && ((e.metaKey || e.ctrlKey) || (!e.shiftKey && isFinePointer))) {
                                  e.preventDefault();
                                  void handleSaveEdit(t, turnIdx);
                                }
                              }}
                              style={{
                                width: "100%",
                                border: "none",
                                outline: "none",
                                resize: "vertical",
                                background: "transparent",
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 15,
                                lineHeight: 1.5,
                                color: "#1A1208",
                              }}
                            />
                            <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-[#E8E0D4]">
                              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.5)" }}>
                                Resending rewinds chat to here
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => { setEditingTurnKey(null); setEditingDraft(""); }}
                                  className="cursor-pointer px-3 py-1.5 rounded-full text-xs font-semibold"
                                  style={{ border: "1px solid #E8E0D4", background: "transparent", color: "#1A1208" }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveEdit(t, turnIdx)}
                                  className="cursor-pointer px-3.5 py-1.5 rounded-full text-xs font-semibold text-white"
                                  style={{ border: "none", backgroundColor: "#A8401C" }}
                                >
                                  Save &amp; resend
                                </button>
                              </div>
                            </div>
                          </div>
                        </motion.div>
                      ) : (
                        <SwipeReplyWrap onQuote={quoteUser}>
                          <div className="group flex flex-col items-end mb-1.5">
                            <div className="flex items-end justify-end gap-1 max-w-full">
                              <div className={`${selectedUserKey === t.localKey ? "flex" : "hidden group-hover:flex group-focus-within:flex"} items-center gap-0.5 shrink-0 mb-0.5`}>
                                {!sending && t.status !== "pending" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedUserKey(null);
                                      setEditingTurnKey(t.localKey);
                                      setEditingDraft(t.userText);
                                    }}
                                    aria-label="Edit and rewind to here"
                                    title="Edit"
                                    className="cursor-pointer flex items-center justify-center rounded-full hover:bg-[#EFE6DA]"
                                    style={{ width: 26, height: 26, border: "none", background: "none", color: "rgba(26,18,8,0.42)" }}
                                  >
                                    <Pencil size={12} />
                                  </button>
                                )}
                                {t.userText && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard.writeText(t.userText).then(() => {
                                        setCopiedUserKey(t.localKey);
                                        haptics.light();
                                        setTimeout(() => setCopiedUserKey((c) => (c === t.localKey ? null : c)), 1400);
                                      }).catch(() => {});
                                    }}
                                    aria-label="Copy your message"
                                    title="Copy"
                                    className="cursor-pointer flex items-center justify-center rounded-full hover:bg-[#EFE6DA]"
                                    style={{ width: 26, height: 26, border: "none", background: "none", color: copiedUserKey === t.localKey ? "#58745A" : "rgba(26,18,8,0.42)" }}
                                  >
                                    {copiedUserKey === t.localKey ? <Check size={12} /> : <Copy size={12} />}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => { setSelectedUserKey(null); quoteUser(); }}
                                  aria-label="Reply to your message"
                                  title="Reply"
                                  className="cursor-pointer flex items-center justify-center rounded-full hover:bg-[#EFE6DA]"
                                  style={{ width: 26, height: 26, border: "none", background: "none", color: "rgba(26,18,8,0.42)" }}
                                >
                                  <Reply size={12} />
                                </button>
                              </div>
                              <div
                                onClick={(e) => { e.stopPropagation(); setSelectedUserKey((cur) => (cur === t.localKey ? null : t.localKey)); }}
                                style={{ maxWidth: "100%", width: "fit-content", flexShrink: 0, backgroundColor: "#F5E8E0", border: "1px solid rgba(200, 82, 42, 0.16)", borderRadius: "18px 18px 5px 18px", padding: t.userText || t.replyQuote ? "8.5px 13px" : "6px", overflowWrap: "anywhere", cursor: "pointer" }}
                              >
                                {t.replyQuote && (
                                  <div
                                    className="mb-1.5 px-2.5 py-1.5 rounded-xl"
                                    style={{
                                      backgroundColor: "rgba(253, 250, 245, 0.72)",
                                      borderLeft: "2.5px solid #C8522A",
                                    }}
                                  >
                                    <p className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 700, color: "#9E3B1A", margin: 0 }}>
                                      {t.replyQuote.author}
                                    </p>
                                    <p className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.7)", margin: 0 }}>
                                      {t.replyQuote.text}
                                    </p>
                                  </div>
                                )}
                                {t.attachments.length > 0 && (
                                  <div className="flex gap-1.5 flex-wrap" style={{ marginBottom: t.userText ? 6 : 0 }}>
                                    {t.attachments.map((k, i) => (
                                      <ChatImage
                                        key={`${t.localKey}-${i}`}
                                        srcOrKey={k}
                                        index={i}
                                        total={t.attachments.length}
                                        onImageLoad={snapOnImageLoad}
                                        onOpen={() => setLightbox({ keys: t.attachments, idx: i })}
                                      />
                                    ))}
                                  </div>
                                )}
                                {t.userText ? <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15.5, lineHeight: 1.45, color: "#1A1208", whiteSpace: "pre-wrap", margin: 0 }}>{t.userText}</p> : null}
                              </div>
                            </div>
                          </div>
                        </SwipeReplyWrap>
                      )}
                      {t.status === "failed" || t.status === "draft_failed" ? (
                        <div style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 16, padding: "12px 14px", maxWidth: "85%" }}>
                          {t.status === "draft_failed" && t.assistantText && <p style={{ whiteSpace: "pre-wrap", marginBottom: 12 }}>{t.assistantText}</p>}
                          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>
                            {t.failedCode === "allowance"
                              ? "Chat is at its usage limit. Try again later."
                              : t.failedCode === "aborted"
                                ? "Stopped."
                                 : t.failedCode === "timeout"
                                  ? "That reply took too long. Try again."
                                : t.failedCode === "interrupted"
                                  ? "Connection interrupted. Retry to recover your reply."
                                : t.failedCode === "upload"
                                  ? "Couldn’t upload those images."
                                  : "Couldn’t finish that reply."}
                          </p>
                          <div className="flex gap-2 mt-2">
                            {t.status === "draft_failed" || turns[turns.length - 1]?.localKey === t.localKey ? (
                              <button type="button" onClick={() => void retryTurn(t)} disabled={sending || turns.some((turn) => turn.status === "drafting")} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600 }}>Retry</button>
                            ) : (
                              <button type="button" onClick={() => void retryTurn(t)} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>Send again</button>
                            )}
                          </div>
                        </div>
                      ) : (() => {
                        const isThisTurnPending = Boolean(pendingTurnId) && (t.localKey === pendingTurnId || t.id === pendingTurnId);
                        const displayAssistantText = isThisTurnPending ? (pendingText || t.assistantText) : t.assistantText;
                        const statusLabel = statusWhisperFor(pendingStatusCode);
                        const whisper = isThisTurnPending ? (waitingSeconds >= 20 ? `${statusLabel || "Still thinking…"} · ${waitingSeconds}s` : statusLabel) : null;
                        return (
                          <div style={{ maxWidth: "65ch" }} aria-busy={isThisTurnPending && sending ? true : undefined}>
                            {displayAssistantText ? (
                              <AssistantBubbles
                                text={displayAssistantText}
                                hasCard={Boolean(t.card)}
                                settled={t.status === "complete" && !isThisTurnPending}
                                createdAt={t.createdAt}
                                onQuote={quoteAssistantBubble}
                                animateBubbles={isThisTurnPending}
                                prefersReducedMotion={prefersReducedMotion}
                              />
                            ) : null}
                            <AnimatePresence initial={false}>
                              {isThisTurnPending && sending && (
                                <motion.div
                                  key="inline-typing"
                                  initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
                                  animate={{ opacity: 1, scale: 1 }}
                                  exit={{ opacity: 0, scale: 0.94 }}
                                  transition={{ duration: 0.14 }}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 8,
                                    marginTop: displayAssistantText ? 4 : 0,
                                    backgroundColor: "#FDFAF5",
                                    border: "1px solid rgba(26, 18, 8, 0.09)",
                                    borderRadius: "18px 18px 18px 5px",
                                    padding: "7px 13px",
                                  }}
                                >
                                  <TypingDots label={whisper || pendingStatusCode || "typing"} />
                                  {whisper && (
                                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>{whisper}</span>
                                  )}
                                </motion.div>
                              )}
                            </AnimatePresence>
                            {isThisTurnPending && pendingStatusCode === "checking" && (
                              <button type="button" onClick={() => void reconcilePending()} className="cursor-pointer mt-2" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "1px solid rgba(26,18,8,0.12)", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>
                                Check again
                              </button>
                            )}
                            {t.status === "drafting" && <DraftProgress startedAt={t.draftStartedAt} onCancel={() => void cancelDraft(t)} />}
                            {t.card ? (
                              <ChatReplyCard
                                turnId={t.id}
                                card={t.card}
                                onQuoteBubble={(q) => {
                                  setQuoteReply(q);
                                  textareaRef.current?.focus();
                                }}
                                onRefine={(r) => {
                                  setRefine(r);
                                  textareaRef.current?.focus();
                                  haptics.light();
                                }}
                              />
                            ) : null}
                          </div>
                        );
                      })()}
                    </motion.article>
                  );
                })}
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
                      {pendingText ? (
                        <AssistantBubbles text={pendingText} animateBubbles prefersReducedMotion={prefersReducedMotion} />
                      ) : null}
                      {sending && (
                        <motion.div
                          initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ duration: 0.14 }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            marginTop: pendingText ? 4 : 0,
                            backgroundColor: "#FDFAF5",
                            border: "1px solid rgba(26, 18, 8, 0.09)",
                            borderRadius: "18px 18px 18px 5px",
                            padding: "7px 13px",
                          }}
                        >
                          <TypingDots label={statusWhisperFor(pendingStatusCode) || pendingStatusCode || "typing"} />
                          {statusWhisperFor(pendingStatusCode) && (
                            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>{statusWhisperFor(pendingStatusCode)}</span>
                          )}
                        </motion.div>
                      )}
                      {pendingStatusCode === "checking" && (
                        <button type="button" onClick={() => void reconcilePending()} className="cursor-pointer mt-2" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "1px solid rgba(26,18,8,0.12)", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>
                          Check again
                        </button>
                      )}
                    </motion.article>
                  )}
                </AnimatePresence>
              </div>
            )}
            <AnimatePresence>
              {showJump && (
                <motion.button
                  key="jump-latest"
                  type="button"
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 10, scale: 0.92 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.92 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  onClick={() => scrollToBottom()}
                  className="cursor-pointer inline-flex items-center gap-1.5"
                  style={{ position: "sticky", bottom: 8, marginLeft: "auto", height: 38, padding: "0 14px", borderRadius: 999, border: "1px solid rgba(26, 18, 8, 0.12)", backgroundColor: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", boxShadow: "0 2px 10px rgba(26,18,8,0.08)" }}
                >
                  <ArrowDown size={14} /> Latest
                </motion.button>
              )}
            </AnimatePresence>
          </div>

          <div style={{ maxWidth: isDesktop ? 720 : undefined, width: "100%", margin: isDesktop ? "0 auto" : undefined, padding: isDesktop ? "8px 24px calc(8px + env(safe-area-inset-bottom))" : "8px 16px calc(8px + env(safe-area-inset-bottom))" }}>
            <ChatComposer key={draftBucketKey}
              draft={draft}
              onDraftChange={setDraft}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
              sending={sending}
              preparing={preparing}
              onSend={() => void doSend()}
              onStop={handleStop}
              quoteReply={quoteReply}
              onClearQuote={() => setQuoteReply(null)}
              refineLabel={refine?.label || null}
              onClearRefine={() => setRefine(null)}
              textareaRef={textareaRef}
              skippedNote={skippedNote}
              onSkippedNoteChange={setSkippedNote}
              droppedFiles={droppedFiles}
              onDroppedFilesHandled={() => setDroppedFiles(null)}
            />
          </div>
          {!isDesktop && !keyboardOpen && <TabBar embedded />}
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
          onOpenThread={(id) => { setDrawerOpen(false); guardIncognitoLeave(() => navigate(`/chat/${id}`)); }}
          onNewChat={() => { setDrawerOpen(false); guardIncognitoLeave(() => navigate("/chat")); }}
          onNewIncognito={() => { setDrawerOpen(false); navigate("/chat/incognito"); }}
          onRename={async (id, t) => { await renameThread(id, t); await loadThreads(null); if (activeThread?.id === id) setActiveThread((a) => (a ? { ...a, title: t } : a)); }}
          onDelete={async (id) => {
            setDeletingId(id);
            try {
              await deleteThread(id);
              setThreads((p) => p.filter((x) => x.id !== id));
              if (activeThreadId === id) navigate("/chat");
            } finally {
              setDeletingId(null);
            }
          }}
          deletingId={deletingId}
        />
      )}

      <AnimatePresence>
        {editingThreadNote && activeThreadId && (
          <motion.div
            key="thread-note-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, zIndex: 92, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
            onClick={() => setEditingThreadNote(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Thread context note"
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.key === "Escape") setEditingThreadNote(false); }}
              style={{ width: "100%", maxWidth: 400, backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20 }}
            >
              <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>Thread note</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.58)", marginTop: 4 }}>
                Persistent background context just for this chat (e.g., who she is, your goal).
              </p>
              <textarea
                autoFocus
                rows={4}
                maxLength={500}
                value={threadNoteDraft}
                onChange={(e) => setThreadNoteDraft(e.target.value)}
                placeholder="e.g., Met Maya on Hinge last Friday, she works nights as a nurse…"
                style={{ width: "100%", marginTop: 12, borderRadius: 12, border: "1px solid #E8E0D4", padding: "10px 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", backgroundColor: "#fff", resize: "vertical" }}
              />
              <div className="flex gap-2 mt-4">
                <button type="button" onClick={() => setEditingThreadNote(false)} className="cursor-pointer flex-1" style={{ height: 44, borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>Cancel</button>
                <button
                  type="button"
                  onClick={async () => {
                    const trimmed = threadNoteDraft.trim().slice(0, 500);
                    try {
                      const updated = await updateThreadNote(activeThreadId, trimmed);
                      setActiveThread(updated.thread);
                      setThreads((p) => p.map((th) => (th.id === activeThreadId ? { ...th, context_note: updated.thread.context_note } : th)));
                      setEditingThreadNote(false);
                      haptics.success();
                    } catch {
                      setSkippedNote("Couldn’t save thread note. Try again.");
                    }
                  }}
                  className="cursor-pointer flex-1" style={{ height: 44, borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}
                >
                  Save
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {leaveConfirm && (
          <motion.div
            key="leave-incognito-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, zIndex: 90, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
            onClick={() => setLeaveConfirm(null)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Leave incognito chat"
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.key === "Escape") setLeaveConfirm(null); }}
              style={{ width: "100%", maxWidth: 380, backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20 }}
            >
              <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>Leave incognito chat?</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8 }}>This chat won’t be saved. Leaving discards it.</p>
              <div className="flex gap-2 mt-4">
                <button type="button" autoFocus onClick={() => setLeaveConfirm(null)} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>Stay</button>
                <button type="button" onClick={() => { const fn = leaveConfirm; setLeaveConfirm(null); fn(); }} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Leave chat</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {lightbox && lightbox.keys[lightbox.idx] && (
          <motion.div
            key="chat-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Image ${lightbox.idx + 1} of ${lightbox.keys.length}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, zIndex: 95, backgroundColor: "rgba(26,18,8,0.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
            onClick={() => setLightbox(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setLightbox(null);
              if (e.key === "ArrowRight" && lightbox.idx < lightbox.keys.length - 1) setLightbox({ ...lightbox, idx: lightbox.idx + 1 });
              if (e.key === "ArrowLeft" && lightbox.idx > 0) setLightbox({ ...lightbox, idx: lightbox.idx - 1 });
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              style={{ position: "relative", maxWidth: "92vw", backgroundColor: "#FDFAF5", borderRadius: 18, padding: 12 }}
            >
            <div className="relative flex items-center justify-center">
              {lightbox.keys.length > 1 && lightbox.idx > 0 && (
                <button
                  type="button"
                  onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx - 1 })}
                  aria-label="Previous image"
                  className="cursor-pointer flex items-center justify-center rounded-full"
                  style={{ position: "absolute", left: 8, zIndex: 2, width: 38, height: 38, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none" }}
                >
                  <ChevronLeft size={20} />
                </button>
              )}
              <R2Image srcOrKey={lightbox.keys[lightbox.idx]} alt={`Chat screenshot ${lightbox.idx + 1}`} style={{ maxWidth: "100%", maxHeight: "72vh", objectFit: "contain", borderRadius: 12 }} />
              {lightbox.keys.length > 1 && lightbox.idx < lightbox.keys.length - 1 && (
                <button
                  type="button"
                  onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx + 1 })}
                  aria-label="Next image"
                  className="cursor-pointer flex items-center justify-center rounded-full"
                  style={{ position: "absolute", right: 8, zIndex: 2, width: 38, height: 38, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none" }}
                >
                  <ChevronRight size={20} />
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 mt-2.5">
              {lightbox.keys.length > 1 ? (
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.6)", paddingLeft: 4 }}>
                  {lightbox.idx + 1} / {lightbox.keys.length}
                </span>
              ) : <span />}
              <button type="button" onClick={() => setLightbox(null)} className="cursor-pointer px-6" style={{ height: 40, borderRadius: 12, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600 }}>Close</button>
            </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function useIsDesktop(): boolean {
  const [v, setV] = useState(() => typeof window !== "undefined" && window.innerWidth >= 900);
  useEffect(() => {
    const onResize = () => setV(window.innerWidth >= 900);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return v;
}

function ChatImage({ srcOrKey, index, total, onOpen, onImageLoad }: { srcOrKey: string; index: number; total: number; onOpen: () => void; onImageLoad?: () => void }) {
  const [failed, setFailed] = useState(false);
  if (failed || !srcOrKey) {
    return (
      <div style={{ width: 120, height: 90, borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#FDFAF5", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)" }}>
        Image {index + 1} unavailable
      </div>
    );
  }
  if (srcOrKey.startsWith("data:") || srcOrKey.startsWith("blob:") || srcOrKey.startsWith("http")) {
    return (
      <button type="button" onClick={onOpen} aria-label={`Open image ${index + 1} of ${total}`} className="cursor-pointer" style={{ background: "none", border: "none", padding: 0 }}>
        <img src={srcOrKey} alt={`Screenshot ${index + 1}`} onLoad={onImageLoad} onError={() => setFailed(true)} style={{ width: 120, height: 90, borderRadius: 10, objectFit: "cover", border: "1px solid #E8E0D4" }} />
      </button>
    );
  }
  return (
    <div onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }} role="button" tabIndex={0} aria-label={`Open image ${index + 1} of ${total}`} style={{ cursor: "pointer" }}>
      <R2Image srcOrKey={srcOrKey} alt={`Screenshot ${index + 1}`} onLoad={onImageLoad} style={{ width: 120, height: 90, borderRadius: 10, objectFit: "cover", border: "1px solid #E8E0D4" }} />
    </div>
  );
}

function DesktopThreadList(props: { threads: ChatThreadSummary[]; activeId: string | null; hasMore: boolean; onLoadMore: () => void; loading: boolean; onOpen: (id: string) => void; onNew: () => void; onNewIncognito: () => void; onRename: (id: string, t: string) => Promise<void>; onDelete: (id: string) => Promise<void>; deletingId: string | null }) {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; title: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!menuFor) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuFor(null); };
    const onClick = () => setMenuFor(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); };
  }, [menuFor]);

  const q = searchQuery.trim().toLowerCase();
  const filteredThreads = q ? props.threads.filter((t) => t.title.toLowerCase().includes(q)) : props.threads;

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
      <div style={{ padding: "12px 12px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 6 }}>
          <NavLink label="Chat" active to="/chat" />
          <NavLink label="Quick" to="/quick" />
        </div>
        <button type="button" onClick={props.onNew} className="cursor-pointer flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90" style={{ height: 42, borderRadius: 12, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>
          <Plus size={16} /> New chat
        </button>
        <div className="relative">
          <Search size={13} color="rgba(26,18,8,0.42)" style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats…"
            aria-label="Search chats"
            style={{
              width: "100%",
              height: 34,
              borderRadius: 10,
              border: "1px solid #E8E0D4",
              backgroundColor: "#FBF7F0",
              paddingLeft: 30,
              paddingRight: searchQuery ? 26 : 10,
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              color: "#1A1208",
              outline: "none",
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="cursor-pointer"
              style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "rgba(26,18,8,0.45)", padding: 2 }}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>
      <nav aria-label="Saved chats" className="flex-1 overflow-y-auto" style={{ padding: "4px 8px" }}>
        {filteredThreads.length === 0 && !props.loading ? (
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.5)", padding: "8px" }}>{q ? "No matching chats" : "No saved chats yet"}</p>
        ) : (
          filteredThreads.map((t) => (
            <div key={t.id} style={{ position: "relative" }}>
              <div className="transition-colors hover:bg-[#F5E8E0]/60" style={{ display: "flex", alignItems: "center", borderRadius: 10, backgroundColor: props.activeId === t.id ? "#F5E8E0" : "transparent", opacity: props.deletingId === t.id ? 0.6 : 1 }}>
                <button type="button" onClick={() => { setMenuFor(null); props.onOpen(t.id); }} aria-label={`Open chat ${t.title}`} className="cursor-pointer flex-1 text-left truncate" style={{ background: "none", border: "none", padding: "10px 8px 10px 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>
                  {t.title}
                </button>
                <button type="button" onClick={(e) => { e.stopPropagation(); setDeleteError(null); setMenuFor(menuFor === t.id ? null : t.id); }} aria-label={`Chat options for ${t.title}`} aria-expanded={menuFor === t.id} className="cursor-pointer flex items-center justify-center shrink-0 rounded-lg hover:bg-black/5" style={{ width: 38, height: 38, border: "none", background: "none", color: "rgba(26,18,8,0.5)" }}>
                  <MoreHorizontal size={16} />
                </button>
              </div>
              {menuFor === t.id && (
                <div role="menu" onClick={(e) => e.stopPropagation()} style={{ position: "absolute", right: 6, top: 42, zIndex: 40, minWidth: 140, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 12, boxShadow: "0 8px 24px rgba(26,18,8,0.14)" }}>
                  <button type="button" role="menuitem" className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/50 rounded-t-xl" style={{ background: "none", border: "none", padding: "10px 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208" }} onClick={() => { setRenaming({ id: t.id, title: t.title }); setMenuFor(null); }}>
                    <Pencil size={14} /> Rename
                  </button>
                  <button type="button" role="menuitem" className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#FDF0F0] rounded-b-xl" style={{ background: "none", border: "none", padding: "10px 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#A8401C" }} onClick={() => { setConfirming({ id: t.id, title: t.title }); setMenuFor(null); }}>
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
              )}
            </div>
          ))
        )}
        {renaming && (
          <div role="dialog" aria-label="Rename chat" style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 12, margin: "4px 8px", padding: 12 }}>
            <label htmlFor="desktop-rename" className="sr-only">Chat title</label>
            <input id="desktop-rename" autoFocus value={renaming.title} onChange={(e) => setRenaming({ ...renaming, title: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null); if (e.key === "Enter") { const t = renaming.title.trim(); if (t.length >= 1 && t.length <= 56) void props.onRename(renaming.id, t).then(() => setRenaming(null)); } }} style={{ width: "100%", height: 40, borderRadius: 10, border: "1px solid #E8E0D4", padding: "0 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, backgroundColor: "#fff" }} />
            <div className="flex gap-2 mt-2">
              <button type="button" onClick={() => setRenaming(null)} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontSize: 13, fontWeight: 600 }}>Cancel</button>
              <button type="button" onClick={() => { const t = renaming.title.trim(); if (t.length < 1 || t.length > 56) return; void props.onRename(renaming.id, t).then(() => setRenaming(null)); }} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontSize: 13, fontWeight: 600 }}>Save</button>
            </div>
          </div>
        )}
        {confirming && (
          <div role="alertdialog" aria-label="Delete chat" style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 12, margin: "4px 8px", padding: 12 }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208", fontWeight: 600 }}>Delete “{confirming.title}”?</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.6)", marginTop: 4 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
            {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{deleteError}</p>}
            <div className="flex gap-2 mt-2">
              <button type="button" autoFocus onClick={() => { setConfirming(null); setDeleteError(null); }} disabled={deleteBusy} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontSize: 13, fontWeight: 600 }}>Cancel</button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => {
                  const id = confirming.id;
                  setDeleteBusy(true);
                  setDeleteError(null);
                  void props.onDelete(id).then(() => setConfirming(null)).catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
                }}
                className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontSize: 13, fontWeight: 600 }}
              >
                {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        )}
        {props.hasMore && (
          <button type="button" onClick={props.onLoadMore} className="cursor-pointer w-full mt-2 transition-colors hover:bg-[#EFE6DA]" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "rgba(26,18,8,0.65)" }}>
            Load older chats
          </button>
        )}
      </nav>
      <div style={{ borderTop: "1px solid #E8E0D4", padding: 10, display: "flex", flexDirection: "column", gap: 2 }}>
        <button type="button" onClick={() => props.onNewIncognito()} className="cursor-pointer text-left flex items-center gap-2 rounded-lg transition-colors hover:bg-[#F5E8E0]/60" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "rgba(26,18,8,0.75)" }}>
          <Lock size={14} /> Incognito chat
        </button>
        <div className="grid grid-cols-2 gap-1">
          <button type="button" onClick={() => navigate("/settings/memory")} className="cursor-pointer text-left flex items-center gap-1.5 rounded-lg transition-colors hover:bg-[#F5E8E0]/60" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.75)" }}>
            <Brain size={14} color="#C8522A" /> Memory
          </button>
          <button type="button" onClick={() => navigate("/voice")} className="cursor-pointer text-left flex items-center gap-1.5 rounded-lg transition-colors hover:bg-[#F5E8E0]/60" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.75)" }}>
            <Mic size={14} color="#C8522A" /> My Voice
          </button>
        </div>
        <FooterLink to="/history" label="History" />
        <FooterLink to="/settings" label="Settings" />
      </div>
    </div>
  );
}

function NavLink({ label, to, active }: { label: string; to: string; active?: boolean }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)} aria-current={active ? "page" : undefined} className="cursor-pointer transition-colors" style={{ flex: 1, textAlign: "center", padding: "10px 0", borderRadius: 10, backgroundColor: active ? "#1A1208" : "transparent", color: active ? "#fff" : "rgba(26,18,8,0.6)", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, border: active ? "none" : "1px solid #E8E0D4" }}>
      {label}
    </button>
  );
}

function FooterLink({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)} className="cursor-pointer text-left rounded-lg transition-colors hover:bg-[#F5E8E0]/60" style={{ padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "rgba(26,18,8,0.7)", background: "none", border: "none", width: "100%" }}>{label}</button>
  );
}

function ThreadOverflowMenu({ onRename, onOpenNote, onDelete, currentTitle }: { onRename: (t: string) => Promise<void>; onOpenNote: () => void; onDelete: () => Promise<void>; currentTitle: string }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(currentTitle);
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!open && !renaming && !confirming) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setRenaming(false); setConfirming(false); } };
    const onClick = () => { if (open) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); };
  }, [open, renaming, confirming]);

  return (
    <div style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => { if (renaming || confirming) { setRenaming(false); setConfirming(false); setOpen(false); } else setOpen((v) => !v); }}
        aria-label={open ? "Close chat options" : "Chat options"}
        aria-haspopup="menu"
        aria-expanded={open}
        className="cursor-pointer flex items-center justify-center rounded-xl transition-colors hover:bg-[#EFE6DA]"
        style={{ width: 42, height: 42, border: "none", background: "none", color: "#1A1208" }}
      >
        <MoreHorizontal size={20} />
      </button>
      {open && !renaming && !confirming && (
        <div role="menu" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 12, minWidth: 165, boxShadow: "0 8px 24px rgba(26,18,8,0.12)" }}>
          <button type="button" role="menuitem" onClick={() => { setValue(currentTitle); setRenaming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/50 rounded-t-xl" style={{ background: "none", border: "none", padding: "11px 14px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>
            <Pencil size={15} /> Rename
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpenNote(); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/50" style={{ background: "none", border: "none", padding: "11px 14px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>
            <NotebookPen size={15} /> Thread note
          </button>
          <button type="button" role="menuitem" onClick={() => { setConfirming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#FDF0F0] rounded-b-xl" style={{ background: "none", border: "none", padding: "11px 14px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#A8401C" }}>
            <Trash2 size={15} /> Delete
          </button>
        </div>
      )}
      {renaming && (
        <div role="dialog" aria-label="Rename chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 12, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 260 }}>
          <label htmlFor="chat-rename" className="sr-only">Chat title</label>
          <input id="chat-rename" autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { const t = value.trim(); if (t.length >= 1 && t.length <= 56) void onRename(t).then(() => setRenaming(false)); } }} style={{ width: "100%", height: 42, borderRadius: 10, border: "1px solid #E8E0D4", padding: "0 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, backgroundColor: "#fff" }} />
          <div className="flex gap-2 mt-2">
            <button type="button" onClick={() => setRenaming(false)} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13 }}>Cancel</button>
            <button type="button" onClick={() => { const t = value.trim(); if (t.length < 1 || t.length > 56) return; void onRename(t).then(() => setRenaming(false)); }} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13 }}>Save</button>
          </div>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-label="Delete chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 14, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 280 }}>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", fontWeight: 600 }}>Delete “{currentTitle}”?</p>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.6)", marginTop: 6 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
          {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{deleteError}</p>}
          <div className="flex gap-2 mt-3">
            <button type="button" autoFocus onClick={() => { setConfirming(false); setDeleteError(null); }} disabled={deleteBusy} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13 }}>Cancel</button>
            <button
              type="button"
              disabled={deleteBusy}
              onClick={() => {
                setDeleteBusy(true);
                setDeleteError(null);
                void onDelete().catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
              }}
              className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13 }}
            >
              {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function useSignOutClear() {
  const { signOut } = useAppContext();
  return signOut;
}
void useSignOutClear;


function DraftProgress({ startedAt, onCancel }: { startedAt?: number; onCancel: () => void }) {
  const start = useRef(startedAt || Date.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start.current) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div style={{ marginTop: 10, padding: "12px 14px", border: "1px solid #E8E0D4", borderRadius: 16, backgroundColor: "#FDFAF5" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <TypingDots label="Generating reply options" />
        <span style={{ fontSize: 13 }}>Writing your options{elapsed >= 10 ? ` · ${elapsed}s` : "…"}</span>
        <button type="button" onClick={onCancel} style={{ marginLeft: "auto", border: "none", background: "transparent", padding: "8px 10px", cursor: "pointer", color: "#A8401C" }}>Cancel options</button>
      </div>
      <p style={{ marginTop: 5, fontSize: 12, color: "rgba(26,18,8,0.55)" }}>You can keep chatting while these generate.</p>
    </div>
  );
}
