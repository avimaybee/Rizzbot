import { withConfirmedSend } from "../utils/sentContext";
import { suggestsReplies, pendingDraftIntent, editingSelection } from "../utils/replyIntent";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useBlocker, useNavigate, useParams } from "react-router";
import { ArrowDown, ArrowUpRight, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Copy, Globe, History as HistoryIcon, ImagePlus, Lock, Menu, Mic, MoreHorizontal, NotebookPen, Pencil, Plus, Reply, Search, Settings as SettingsIcon, SquarePen, Trash2, X, Zap } from "lucide-react";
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
  type ChatSource,
  type ChatTurnWire,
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
import { ChatReplyCard } from "./quick/ChatReplyCard";
import { R2Image } from "./ui/R2Image";
import { useToast } from "./ui/Toast";
import { haptics } from "../utils/haptics";
import { formatTimeAgo } from "../utils/formatTime";

interface ChatScreenProps {
  incognito?: boolean;
}

type UiTurn = ChatTurnWire & {
  localKey: string;
  failedCode?: string;
  failedMessage?: string;
  localImages?: ComposerAttachment[];
  draftStartedAt?: number;
  previewCard?: unknown;
  pendingUpload?: ComposerAttachment[];
};

interface RefineSelection {
  sourceTurnId: string;
  tone?: string;
  optionIndex?: number;
  bubbleIndex?: number;
  label: string;
}

interface BackgroundNotice {
  threadId: string | null;
  title: string;
  text: string;
  kind: "ready" | "error";
}

interface LeaveConfirmState {
  kind: "leave" | "restart";
  onConfirm: () => void;
}

const NON_RETRYABLE_FAILURE_CODES = new Set([
  "draft_active",
  "invalid_input",
  "unauthorized",
  "not_found",
]);

function isRetryableFailure(code?: string): boolean {
  return !code || !NON_RETRYABLE_FAILURE_CODES.has(code);
}

function failedCopyFor(turn: UiTurn): string {
  if (turn.failedMessage) return turn.failedMessage;
  if (turn.failedCode === "allowance") return "Chat is at its usage limit. Try again later.";
  if (turn.failedCode === "aborted") return "Stopped.";
  if (turn.failedCode === "draft_active") return "Options are still generating. Wait for them or cancel them first.";
  if (turn.failedCode === "invalid_input") return "That message couldn’t be sent. Edit it and try again.";
  if (turn.failedCode === "timeout") return "That reply took too long. Try again.";
  if (turn.failedCode === "interrupted") return "Connection interrupted. Retry to recover your reply.";
  if (turn.failedCode === "upload") return "Couldn’t upload those images.";
  if (turn.failedCode === "not_found") return "This chat isn’t available.";
  if (turn.failedCode === "search_unavailable") return "Web search is unavailable right now. Try again in a moment.";
  if (turn.failedCode === "search_answer_failed") return "Search worked, but I couldn't finish the answer. Retry to try again.";
  if (turn.failedCode === "search_invalid") return "Couldn't run that search. Try again.";
  if (turn.failedCode === "search_failed") return "Web search failed. Try again in a moment.";
  if (turn.failedCode === "unauthorized") return "Sign in to use Chat.";
  return "Couldn’t finish that reply.";
}

function backgroundFailureText(code: string, message: string): string {
  if (code === "allowance") return "Chat is at its usage limit. Try again later.";
  if (code === "unauthorized") return "Sign in to use Chat.";
  if (code === "not_found") return "This chat isn’t available.";
  if (message && /option/i.test(message)) return message;
  if (code === "interrupted") return "Connection interrupted. Open the chat to retry your options.";
  return "Couldn’t finish those options.";
}

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Normalize wire/cached turns into the local UI shape shared by fresh loads and cache reads. */
function normalizeWireTurns(wireTurns?: ChatTurnWire[]): UiTurn[] {
  return (wireTurns || []).map((t) => (
    t.status === "stopped"
      ? { ...t, status: "failed", failedCode: "aborted", failedMessage: "Stopped.", localKey: t.id }
      : { ...t, status: t.status === "expired" ? "failed" : t.status, localKey: t.id }
  ));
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
  const startRef = useRef<{ x: number; y: number; active: boolean; locked: boolean; firedHaptic: boolean; lastDx: number; pointerId: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!e.isPrimary || e.button > 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, button, a, [role='button']")) return;
    startRef.current = { x: e.clientX, y: e.clientY, active: true, locked: false, firedHaptic: false, lastDx: 0, pointerId: e.pointerId };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const st = startRef.current;
    if (!st || !st.active || e.pointerId !== st.pointerId) return;
    const diffX = e.clientX - st.x;
    const diffY = e.clientY - st.y;
    if (!st.locked) {
      if (Math.abs(diffY) > 10 && Math.abs(diffY) > Math.abs(diffX)) {
        st.active = false;
        return;
      }
      if (diffX > 10 && diffX > Math.abs(diffY) * 1.25) {
        st.locked = true;
        try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* capture is best-effort */ }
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

  const finish = (e?: React.PointerEvent) => {
    const st = startRef.current;
    if (st && e && e.pointerId !== st.pointerId) return;
    startRef.current = null;
    if (st) {
      try {
        if (e?.currentTarget?.hasPointerCapture?.(st.pointerId)) e.currentTarget.releasePointerCapture(st.pointerId);
      } catch { /* ignore */ }
      if (st.lastDx >= 44 && st.locked) {
        onQuote();
      }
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
      style={{ position: "relative", width: "100%", touchAction: "pan-y", userSelect: dragging ? "none" : undefined }}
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

interface MessageAction {
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  ariaLabel?: string;
}

interface MessageSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  actions?: MessageAction[];
  actionsLabel?: string;
  children: React.ReactNode;
}

/**
 * Message bubble surface:
 * - Desktop reveals the quiet inline actions on hover/focus (CSS).
 * - Touch/pen long-press opens a small anchored action menu (Instagram-style).
 * - Keyboard/assistive users can focus the bubble and press Enter to open it.
 */
function MessageSurface({
  actions = [],
  actionsLabel = "Message options",
  children,
  style,
  className = "",
  onClickCapture,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onContextMenu,
  ...rest
}: MessageSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdOriginRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const suppressClickRef = useRef(false);
  const [menu, setMenu] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const hasActions = actions.length > 0;

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const cancelHold = useCallback(() => {
    clearHoldTimer();
    holdOriginRef.current = null;
  }, [clearHoldTimer]);

  const openMenu = useCallback(() => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return;
    const estimatedHalfWidth = Math.min((actions.length * 78 + 12) / 2, (window.innerWidth - 24) / 2);
    const center = rect.left + rect.width / 2;
    const left = Math.min(Math.max(center, estimatedHalfWidth + 12), Math.max(estimatedHalfWidth + 12, window.innerWidth - estimatedHalfWidth - 12));
    const above = rect.top > 104;
    setMenu({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  }, [actions.length]);

  const dismissMenu = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        try { surfaceRef.current?.focus({ preventScroll: true }); } catch { /* ignore */ }
      });
    }
  }, []);

  // Track the armed pointer at window level: SwipeReplyWrap captures the pointer when a
  // horizontal swipe locks, so the bubble's own move/up handlers stop receiving events.
  useEffect(() => {
    const onWindowMove = (e: PointerEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) cancelHold();
    };
    const onWindowEnd = (e: PointerEvent) => {
      const origin = holdOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      cancelHold();
    };
    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowEnd);
    window.addEventListener("pointercancel", onWindowEnd);
    return () => {
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowEnd);
      window.removeEventListener("pointercancel", onWindowEnd);
      clearHoldTimer();
    };
  }, [cancelHold, clearHoldTimer]);

  useEffect(() => {
    if (!menu) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>("button");
    first?.focus({ preventScroll: true });
    const close = () => dismissMenu(false);
    const onDocPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismissMenu(true);
      }
    };
    document.addEventListener("pointerdown", onDocPointerDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onDocPointerDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu, dismissMenu]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(e);
    if (!hasActions || e.pointerType === "mouse" || !e.isPrimary) return;
    clearHoldTimer();
    holdOriginRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      holdOriginRef.current = null;
      suppressClickRef.current = true;
      try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
      haptics.light();
      openMenu();
      window.setTimeout(() => { suppressClickRef.current = false; }, 450);
    }, 420);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(e);
    const origin = holdOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) cancelHold();
  };

  const finishHold = (e: React.PointerEvent<HTMLDivElement>) => {
    cancelHold();
    if (e.type === "pointercancel") onPointerCancel?.(e);
    else onPointerUp?.(e);
  };

  const menuWidth = actions.length * 78 + 12;
  const menuNode = menu && createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={actionsLabel}
      data-message-action
      style={{
        position: "fixed",
        left: menu.left,
        top: menu.top,
        transform: menu.above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
        zIndex: 130,
        display: "flex",
        alignItems: "center",
        gap: 4,
        width: menuWidth,
        padding: 5,
        borderRadius: 14,
        border: "1px solid rgba(26,18,8,0.10)",
        backgroundColor: "#FDFAF5",
        boxShadow: "0 6px 20px rgba(26,18,8,0.12)",
        fontFamily: "'DM Sans', sans-serif",
      }}
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") || []);
        if (!items.length) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.shiftKey ? (idx <= 0 ? items.length - 1 : idx - 1) : (idx === items.length - 1 ? 0 : idx + 1);
        e.preventDefault();
        items[next]?.focus({ preventScroll: true });
      }}
    >
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          role="menuitem"
          data-message-action
          aria-label={action.ariaLabel || action.label}
          onClick={() => {
            setMenu(null);
            action.onSelect();
          }}
          style={{
            flex: 1,
            minWidth: 0,
            height: 44,
            padding: "0 8px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            border: "none",
            borderRadius: 10,
            background: "transparent",
            color: "#1A1208",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13,
            fontWeight: 600,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
          onPointerEnter={(e) => { e.currentTarget.style.backgroundColor = "#F5E8E0"; }}
          onPointerLeave={(e) => { e.currentTarget.style.backgroundColor = "transparent"; }}
          onFocus={(e) => { e.currentTarget.style.backgroundColor = "#F5E8E0"; }}
          onBlur={(e) => { e.currentTarget.style.backgroundColor = "transparent"; }}
        >
          <span aria-hidden="true" style={{ display: "inline-flex", flexShrink: 0 }}>{action.icon}</span>
          <span>{action.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );

  return (
    <>
      <div
        {...rest}
        ref={surfaceRef}
        tabIndex={hasActions ? 0 : undefined}
        role={hasActions ? "group" : undefined}
        aria-label={hasActions ? actionsLabel : undefined}
        aria-haspopup={hasActions ? "menu" : undefined}
        aria-expanded={hasActions && menu ? true : undefined}
        className={`hold-surface ${className}`.trim()}
        style={{
          ...style,
          transform: menu ? "scale(0.985)" : style?.transform,
          transition: style?.transition || "transform 140ms ease",
          WebkitTouchCallout: "none",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishHold}
        onPointerCancel={finishHold}
        onContextMenu={(e) => {
          if (hasActions) {
            onContextMenu?.(e);
            if (window.matchMedia("(hover: none), (pointer: coarse)").matches) {
              e.preventDefault();
              openMenu();
            }
          }
        }}
        onClickCapture={(e) => {
          if (suppressClickRef.current) {
            e.preventDefault();
            e.stopPropagation();
            suppressClickRef.current = false;
            return;
          }
          onClickCapture?.(e);
        }}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && hasActions && (e.key === "Enter" || e.key === " " || e.key === "ContextMenu")) {
            e.preventDefault();
            openMenu();
          } else {
            onKeyDown?.(e);
          }
        }}
      >
        {children}
      </div>
      {menuNode}
    </>
  );
}

function splitAssistantBubbles(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Drop an unfinished trailing bubble from a stopped stream; keep only completed bubbles. */
function completeBubbleText(raw: string): string {
  if (!raw || !/\n{2,}/.test(raw)) return "";
  const parts = raw.split(/\n{2,}/);
  if (parts.length < 2) return "";
  return parts.slice(0, -1).map((part) => part.trim()).filter(Boolean).join("\n\n");
}

// Human-ish typing pause before each follow-up bubble lands (first bubble is never delayed).
const BUBBLE_TYPING_MIN_MS = 90;
const BUBBLE_TYPING_MAX_MS = 240;
function bubbleLandingDelayMs(text: string): number {
  const chars = text.replace(/\s+/g, " ").trim().length;
  return Math.min(BUBBLE_TYPING_MAX_MS, Math.max(BUBBLE_TYPING_MIN_MS, 70 + chars * 2));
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

function formatSourceHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

/** Server-returned source links for sourced search turns (quiet hairline pill that unfolds into a single grouped list). */
function TurnSources({ sources }: { sources?: ChatSource[] }) {
  const [open, setOpen] = useState(false);
  const valid = (sources || []).filter((source) => /^https?:\/\//i.test(source.url)).slice(0, 4);
  if (!valid.length) return null;

  const hosts = Array.from(new Set(valid.map((s) => formatSourceHost(s.url)).filter(Boolean)));
  const countLabel = `${valid.length} source${valid.length === 1 ? "" : "s"}`;
  const hostPreview = hosts.length === 1 ? hosts[0] : hosts.length > 1 ? `${hosts[0]} +${hosts.length - 1}` : "";

  return (
    <div style={{ marginTop: 6, maxWidth: "min(88%, 360px)" }}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${countLabel}: ${open ? "hide" : "show"} sources`}
        className="cursor-pointer inline-flex items-center gap-1.5 rounded-full transition-all active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A8401C]"
        style={{
          height: 24,
          padding: "0 8px 0 7px",
          border: "none",
          backgroundColor: open ? "#F5E8E0" : "rgba(253,250,245,0.78)",
          boxShadow: open ? "0 0 0 1px rgba(168,64,28,0.22)" : "0 0 0 1px rgba(26,18,8,0.08)",
          fontFamily: "'DM Sans', sans-serif",
          fontSize: 11.5,
          fontWeight: 500,
          color: open ? "#9E3B1A" : "#6B5E52",
        }}
      >
        <Globe size={11} strokeWidth={2} aria-hidden="true" style={{ opacity: open ? 0.9 : 0.7, flexShrink: 0 }} />
        <span>{countLabel}</span>
        {hostPreview && (
          <span
            aria-hidden="true"
            className="truncate"
            style={{
              maxWidth: 140,
              fontSize: 11,
              color: open ? "rgba(158,59,26,0.72)" : "rgba(26,18,8,0.42)",
            }}
          >
            · {hostPreview}
          </span>
        )}
        <ChevronDown
          size={11}
          strokeWidth={2.2}
          aria-hidden="true"
          style={{
            flexShrink: 0,
            opacity: 0.65,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="sources-panel"
            aria-label="Sources"
            role="group"
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{ opacity: 1, height: "auto", marginTop: 6 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "hidden" }}
          >
            <div
              className="overflow-hidden"
              style={{
                borderRadius: 11,
                backgroundColor: "#FDFAF5",
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 1px 3px rgba(26,18,8,0.04)",
              }}
            >
              {valid.map((source, idx) => {
                const host = formatSourceHost(source.url);
                const title = (source.title || "").trim() || host || source.url;
                return (
                  <a
                    key={`${source.url}-${idx}`}
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center gap-2 transition-colors hover:bg-[#F7F1E8] active:bg-[#F3E9DC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                    style={{
                      padding: "7px 9px",
                      minHeight: 36,
                      borderTop: idx === 0 ? "none" : "1px solid rgba(26,18,8,0.06)",
                      textDecoration: "none",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="shrink-0 flex items-center justify-center"
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        backgroundColor: "#F2EAE0",
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 10,
                        fontWeight: 600,
                        color: "#6B5E52",
                      }}
                    >
                      {idx + 1}
                    </span>
                    <span className="min-w-0 flex-1 block">
                      <span
                        className="block truncate"
                        style={{
                          fontFamily: "'DM Sans', sans-serif",
                          fontSize: 12.5,
                          fontWeight: 500,
                          lineHeight: 1.25,
                          color: "#1A1208",
                        }}
                      >
                        {title}
                      </span>
                      {host && host !== title && (
                        <span
                          className="block truncate"
                          style={{
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 10.5,
                            lineHeight: 1.25,
                            color: "rgba(26,18,8,0.46)",
                            marginTop: 1,
                          }}
                        >
                          {host}
                        </span>
                      )}
                    </span>
                    <ArrowUpRight
                      size={13}
                      strokeWidth={2}
                      aria-hidden="true"
                      className="shrink-0 transition-transform group-hover:translate-x-[1px] group-hover:-translate-y-[1px]"
                      style={{ color: "rgba(26,18,8,0.34)" }}
                    />
                  </a>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AssistantBubbles({
  text,
  hasCard,
  settled,
  createdAt,
  onQuote,
  animateBubbles,
  prefersReducedMotion,
  paceBubbles,
  streaming,
  onPacingDone,
  onCopiedFromMenu,
}: {
  text: string;
  hasCard?: boolean;
  settled?: boolean;
  createdAt?: string;
  onQuote?: (quotedText: string) => void;
  animateBubbles?: boolean;
  prefersReducedMotion?: boolean | null;
  paceBubbles?: boolean;
  streaming?: boolean;
  onPacingDone?: () => void;
  onCopiedFromMenu?: () => void;
}) {
  const rawBubbles = splitAssistantBubbles(text);
  // Never reveal a partial bubble while the model is still streaming: hold the
  // trailing in-progress chunk until a blank-line boundary or stream completion.
  const hidePartialLast = Boolean(streaming) && !settled;
  const bubbles = hidePartialLast ? rawBubbles.slice(0, Math.max(0, rawBubbles.length - 1)) : rawBubbles;
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [copyFailedIdx, setCopyFailedIdx] = useState<number | null>(null);
  const bubbleTextRefs = useRef<Record<number, HTMLParagraphElement | null>>({});
  const pacingActive = Boolean(paceBubbles) && !prefersReducedMotion;
  const [revealedCount, setRevealedCount] = useState(1);
  const pacingDoneRef = useRef(false);
  const visibleCount = pacingActive
    ? Math.min(bubbles.length, Math.max(1, revealedCount))
    : bubbles.length;
  const visibleBubbles = bubbles.slice(0, visibleCount);
  const pacingInProgress = pacingActive && revealedCount < bubbles.length;
  const actionsReady = Boolean(settled) && !pacingInProgress;
  const shouldShowTyping = Boolean(streaming) || (pacingActive && revealedCount < bubbles.length);
  const shouldAnimateIn = (Boolean(animateBubbles) || pacingActive) && !prefersReducedMotion;

  useEffect(() => {
    if (!pacingActive) return;
    if (revealedCount >= bubbles.length) return;
    const nextIdx = revealedCount;
    // Reveal only complete bubbles (all but the last partial one), or the final bubble once streaming settles.
    const nextComplete = nextIdx < bubbles.length - 1 || Boolean(settled);
    if (!nextComplete) return;
    const delay = bubbleLandingDelayMs(bubbles[nextIdx] || "");
    const timer = window.setTimeout(() => {
      setRevealedCount((count) => Math.max(count, nextIdx + 1));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [pacingActive, revealedCount, bubbles.length, settled]);

  useEffect(() => {
    if (!pacingActive || pacingDoneRef.current) return;
    if (revealedCount < bubbles.length || !settled) return;
    pacingDoneRef.current = true;
    onPacingDone?.();
  }, [pacingActive, revealedCount, bubbles.length, settled, onPacingDone]);

  if (!rawBubbles.length) return null;

  const handleCopyBubble = async (chunk: string, idx: number, fromMenu = false) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(chunk);
      setCopiedIdx(idx);
      setCopyFailedIdx(null);
      haptics.light();
      if (fromMenu) onCopiedFromMenu?.();
      window.setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1400);
    } catch {
      setCopiedIdx(null);
      setCopyFailedIdx(idx);
      const el = bubbleTextRefs.current[idx];
      if (el) {
        try {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        } catch { /* selection fallback is best-effort */ }
      }
      haptics.error();
      window.setTimeout(() => setCopyFailedIdx((c) => (c === idx ? null : c)), 6000);
    }
  };

  const ts = formatShortTime(createdAt);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2.5, marginBottom: hasCard ? 6 : 0 }}>
      {visibleBubbles.map((chunk, i) => {
        const isFirst = i === 0;
        const isLast = i === bubbles.length - 1;
        const radius =
          bubbles.length === 1
            ? "15px 15px 15px 4px"
            : isFirst
              ? "15px 15px 15px 5px"
              : isLast
                ? "5px 15px 15px 4px"
                : "5px 15px 15px 5px";
        const bubbleActions: MessageAction[] = actionsReady
          ? [
              {
                label: copiedIdx === i ? "Copied" : "Copy",
                icon: copiedIdx === i ? <Check size={14} /> : <Copy size={14} />,
                ariaLabel: "Copy message",
                onSelect: () => void handleCopyBubble(chunk, i, true),
              },
              ...(onQuote
                ? [{
                    label: "Reply",
                    icon: <Reply size={14} />,
                    ariaLabel: `Reply to this message: ${chunk.slice(0, 60)}`,
                    onSelect: () => onQuote(chunk),
                  }]
                : []),
            ]
          : [];
        const row = (
          <div className="flex items-end gap-1.5 max-w-full" style={{ width: "100%" }}>
            <MessageSurface
              actions={bubbleActions}
              actionsLabel="Message options"
              className="assistant-bubble"
              style={{
                maxWidth: actionsReady ? "min(86%, calc(100% - 62px))" : "86%",
                width: "fit-content",
                backgroundColor: "#FDFAF5",
                boxShadow: "0 0 0 1px rgba(26, 18, 8, 0.08)",
                borderRadius: radius,
                padding: "7px 11px",
                overflowWrap: "anywhere",
              }}
            >
              <p
                ref={(el) => { bubbleTextRefs.current[i] = el; }}
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, lineHeight: 1.44, letterSpacing: "-0.008em", color: "#1A1208", whiteSpace: "pre-wrap", margin: 0, userSelect: "text" }}
              >
                {renderInlineText(chunk)}
              </p>
            </MessageSurface>
            {actionsReady && (
              <div className="message-actions flex items-center gap-0.5 shrink-0 mb-0.5">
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
                    className="cursor-pointer flex items-center justify-center rounded-full transition-colors hover:bg-[#EFE6DA]"
                    style={{ width: 44, height: 44, margin: "-9px -9px -9px 0", border: "none", background: "none", color: "rgba(26,18,8,0.42)" }}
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
            initial={shouldAnimateIn ? { opacity: 0, y: 5 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="group/bubble message-block"
            style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", width: "100%" }}
          >
            {actionsReady && onQuote ? (
              <SwipeReplyWrap onQuote={() => onQuote(chunk)}>{row}</SwipeReplyWrap>
            ) : (
              row
            )}
            {copyFailedIdx === i && (
              <span role="status" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "#A8401C", marginLeft: 4, marginTop: 2 }}>
                Couldn’t copy automatically — text selected, copy it manually.
              </span>
            )}
          </motion.div>
        );
      })}
      {shouldShowTyping && (
        <motion.div
          key="bubble-typing"
          initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.14 }}
          role="status"
          aria-label="Kai is typing"
          style={{
            display: "inline-flex",
            alignItems: "center",
            marginTop: visibleBubbles.length ? 4 : 0,
            backgroundColor: "#FDFAF5",
            border: "1px solid rgba(26, 18, 8, 0.09)",
            borderRadius: "18px 18px 18px 5px",
            padding: "7px 13px",
          }}
        >
          <TypingDots label="Kai is typing" />
        </motion.div>
      )}
      {actionsReady && !hasCard && ts && (
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, color: "rgba(26,18,8,0.42)", marginTop: 1, marginLeft: 4 }}>
          {ts}
        </span>
      )}
    </div>
  );
}

function statusWhisperFor(code: string): string | null {
  if (code === "uploading") return "Uploading…";
  if (code === "thinking") return "Thinking…";
  if (code === "drafting") return "Writing options…";
  if (code === "refining") return "Reworking…";
  if (code === "searching") return "Searching the web...";
  if (code === "reading") return "Reading screenshots…";
  if (code === "reconnecting") return "Reconnecting…";
  return null;
}

function humanStatusLabel(code: string): string {
  return statusWhisperFor(code) || "Thinking…";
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

  // Hand shared files to the same image preparation queue as paste and drag.
  useEffect(() => {
    if (isIncognito || routeThreadId || !window.location.hash.startsWith("#share=")) return;
    const token = window.location.hash.slice(7);
    const channel = new MessageChannel();
    const finish = (files: File[]) => {
      channel.port1.close();
      window.clearTimeout(timeout);
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      if (files.length) setDroppedFiles(files);
      else setSkippedNote("Couldn’t open that share. Attach up to 10 screenshots here.");
    };
    const timeout = window.setTimeout(() => finish([]), 4000);
    channel.port1.onmessage = event => finish(event.data);
    // Defer the single-use claim until after React's development effect replay.
    const claim = window.setTimeout(() => {
      navigator.serviceWorker?.controller?.postMessage({ type: "claim-screenshots", token }, [channel.port2]);
    }, 0);
    return () => { window.clearTimeout(claim); window.clearTimeout(timeout); channel.port1.close(); };
  }, [isIncognito, routeThreadId]);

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
    const existing = (activeThread?.context_note || "").trim();
    const nextNote = withConfirmedSend(existing, snippet, appSettings.autoLearnVoice);
    if (nextNote.length > 500) {
      toast("Chat note is full. Shorten it before saving this reply.", "error");
      return false;
    }
    try {
      const updated = await updateThreadNote(activeThreadId, nextNote);
      if (activeThreadIdRef.current !== activeThreadId) return true;
      setActiveThread(updated.thread);
      setThreads((p) => p.map((th) => (th.id === activeThreadId ? { ...th, context_note: updated.thread.context_note } : th)));
      toast("Saved what you sent for Kai", "success");
      if (appSettings.autoLearnVoice && original && original.trim() !== sentText.trim()) {
        void triggerPassiveVoiceLearning([], profile => applyLearnedProfile(profile), { original, sent: sentText });
      }
      return true;
    } catch {
      toast("Couldn’t save what you sent. Try again.", "error");
      return false;
    }
  }, [isIncognito, activeThreadId, activeThread?.context_note, toast, appSettings.autoLearnVoice, applyLearnedProfile]);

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
                {turns.map((t, turnIdx) => {
                  const isEditingThis = editingTurnKey === t.localKey;
                  const userTs = formatShortTime(t.createdAt);
                  const quoteUser = () => {
                    const snippet = t.userText.trim() || (t.attachments.length ? `Screenshot${t.attachments.length > 1 ? "s" : ""}` : "");
                    if (!snippet) return;
                    applyQuoteReply({ author: "You", text: snippet.slice(0, 400), turnId: t.id });
                    textareaRef.current?.focus();
                  };
                  const quoteAssistantBubble = (chunk: string) => {
                    const snippet = chunk.trim();
                    if (!snippet) return;
                    applyQuoteReply({ author: "Kai", text: snippet.slice(0, 400), turnId: t.id });
                    textareaRef.current?.focus();
                  };
                  const snapOnImageLoad = () => {
                    if (followRef.current && scrollRef.current) {
                      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                    }
                  };
                  const copyUserMessage = async (announceCopied = false) => {
                    if (!t.userText) return;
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
                  };
                  const startEditUser = () => {
                    setEditingTurnKey(t.localKey);
                    setEditingDraft(t.userText);
                    setEditError(null);
                    setEditingBusy(false);
                  };
                  const userActions: MessageAction[] = [];
                  if (!sending && t.status !== "pending") {
                    userActions.push({ label: "Edit", icon: <Pencil size={14} />, ariaLabel: "Edit and rewind to here", onSelect: startEditUser });
                  }
                  if (t.userText) {
                    userActions.push({
                      label: copiedUserKey === t.localKey ? "Copied" : "Copy",
                      icon: copiedUserKey === t.localKey ? <Check size={14} /> : <Copy size={14} />,
                      ariaLabel: "Copy your message",
                      onSelect: () => void copyUserMessage(true),
                    });
                  }
                  userActions.push({ label: "Reply", icon: <Reply size={14} />, ariaLabel: "Reply to your message", onSelect: () => { quoteUser(); } });
                  return (
                    <motion.article
                      key={t.localKey}
                      data-turn={t.id}
                      initial={prefersReducedMotion || turnIdx < turns.length - 1 ? false : { opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      style={{ marginBottom: 10 }}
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
                              maxLength={12_000}
                              disabled={editingBusy}
                              onChange={(e) => { setEditingDraft(e.target.value); if (editError) setEditError(null); }}
                              rows={3}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") { if (!editingBusy) { setEditingTurnKey(null); setEditingDraft(""); setEditError(null); } return; }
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
                            {editError && (
                              <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{editError}</p>
                            )}
                            <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-[#E8E0D4]">
                              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.5)" }}>
                                Resending rewinds chat to here · {editingDraft.length.toLocaleString()} / 12,000
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={editingBusy}
                                  onClick={() => { if (!editingBusy) { setEditingTurnKey(null); setEditingDraft(""); setEditError(null); } }}
                                  className="cursor-pointer px-3 py-1.5 rounded-full text-xs font-semibold"
                                  style={{ border: "1px solid #E8E0D4", background: "transparent", color: "#1A1208", opacity: editingBusy ? 0.5 : 1 }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={editingBusy}
                                  onClick={() => void handleSaveEdit(t, turnIdx)}
                                  className="cursor-pointer px-3.5 py-1.5 rounded-full text-xs font-semibold text-white"
                                  style={{ border: "none", backgroundColor: "#A8401C", opacity: editingBusy ? 0.6 : 1 }}
                                >
                                  {editingBusy ? "Resending…" : "Save & resend"}
                                </button>
                              </div>
                            </div>
                          </div>
                        </motion.div>
                      ) : (t.userText.trim() || t.replyQuote || t.attachments.length > 0) ? (
                        <SwipeReplyWrap onQuote={quoteUser}>
                          <div className="group message-block flex flex-col items-end mb-1.5">
                            <div className="flex items-end justify-end gap-1 max-w-full" style={{ width: "100%" }}>
                              <div className="message-actions flex items-center gap-0.5 shrink-0 mb-0.5">
                                {!sending && t.status !== "pending" && (
                                  <button
                                    type="button"
                                    onClick={startEditUser}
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
                                    onClick={() => void copyUserMessage()}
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
                                  onClick={() => quoteUser()}
                                  aria-label="Reply to your message"
                                  title="Reply"
                                  className="cursor-pointer flex items-center justify-center rounded-full hover:bg-[#EFE6DA]"
                                  style={{ width: 26, height: 26, border: "none", background: "none", color: "rgba(26,18,8,0.42)" }}
                                >
                                  <Reply size={12} />
                                </button>
                              </div>
                              <MessageSurface
                                actions={userActions}
                                actionsLabel="Your message options"
                                className="user-bubble"
                                style={{ maxWidth: "calc(100% - 72px)", width: "fit-content", flexShrink: 0, backgroundColor: "#F5E8E0", boxShadow: "0 0 0 1px rgba(168, 64, 28, 0.14)", borderRadius: "15px 15px 4px 15px", padding: t.userText || t.replyQuote ? "7px 11px" : "5px", overflowWrap: "anywhere" }}
                              >
                                {t.replyQuote && (
                                  <div
                                    className="mb-1 px-2 py-1 rounded-lg"
                                    style={{
                                      backgroundColor: "rgba(253, 250, 245, 0.78)",
                                      borderLeft: "2px solid #C8522A",
                                    }}
                                  >
                                    <p className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 600, color: "#9E3B1A", margin: 0 }}>
                                      {t.replyQuote.author}
                                    </p>
                                    <p className="truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.7)", margin: 0 }}>
                                      {t.replyQuote.text}
                                    </p>
                                  </div>
                                )}
                                {t.attachments.length > 0 && (
                                  <div className="flex gap-1.5 flex-wrap" style={{ marginBottom: t.userText ? 5 : 0 }}>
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
                                {t.userText ? <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, lineHeight: 1.42, letterSpacing: "-0.008em", color: "#1A1208", whiteSpace: "pre-wrap", margin: 0 }}>{t.userText}</p> : null}
                              </MessageSurface>
                            </div>
                          </div>
                        </SwipeReplyWrap>
                      ) : null}
                      {t.status === "failed" || t.status === "draft_failed" ? (() => {
                        if (t.failedCode === "aborted") {
                          const stoppedText = completeBubbleText(t.assistantText || "");
                          const isDraftStop = t.status === "draft_failed";
                          const latestFailed = turns[turns.length - 1]?.localKey === t.localKey;
                          const willRetry = isDraftStop || latestFailed;
                          const retryDisabled = willRetry ? (sending || draftRunning) : (sending || preparing);
                          const retryButton = (
                            <button
                              type="button"
                              onClick={() => void retryTurn(t)}
                              disabled={retryDisabled}
                              className="cursor-pointer"
                              style={{ border: "none", background: "none", padding: "4px 2px", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#9E3B1A", opacity: retryDisabled ? 0.5 : 1 }}
                            >
                              {willRetry ? "Retry" : "Copy to composer"}
                            </button>
                          );
                          if (stoppedText) {
                            return (
                              <div style={{ marginBottom: 12, maxWidth: "65ch" }}>
                                <AssistantBubbles
                                  text={stoppedText}
                                  settled
                                  createdAt={t.createdAt}
                                  onQuote={quoteAssistantBubble}
                                  prefersReducedMotion={prefersReducedMotion}
                                  onCopiedFromMenu={() => toast("Copied to clipboard", "success")}
                                />
                                {isDraftStop && (
                                  <div className="flex items-center gap-2" style={{ marginTop: 4, marginLeft: 4 }}>
                                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.52)" }}>Options stopped.</span>
                                    {retryButton}
                                  </div>
                                )}
                                <TurnSources sources={t.sources} />
                              </div>
                            );
                          }
                          return (
                            <div className="flex items-center gap-2" style={{ marginBottom: 12, marginLeft: 4, maxWidth: "65ch" }}>
                              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>{isDraftStop ? "Options stopped." : "Stopped."}</span>
                              {retryButton}
                            </div>
                          );
                        }
                        const latestFailed = turns[turns.length - 1]?.localKey === t.localKey;
                        const retryable = isRetryableFailure(t.failedCode);
                        return (
                          <>
                            {t.assistantText && (
                              <div style={{ marginBottom: 8, maxWidth: "85%" }}>
                                <AssistantBubbles text={t.assistantText} settled={false} prefersReducedMotion={prefersReducedMotion} />
                              </div>
                            )}
                            <div style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 16, padding: "12px 14px", maxWidth: "85%" }}>
                              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>
                                {failedCopyFor(t)}
                              </p>
                              <div className="flex gap-2 mt-2 items-center flex-wrap">
                                {(t.status === "draft_failed" || latestFailed) && retryable ? (
                                  <button type="button" onClick={() => void retryTurn(t)} disabled={sending || draftRunning} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, opacity: sending || draftRunning ? 0.55 : 1 }}>Retry</button>
                                ) : (
                                  <button type="button" onClick={() => reuseFailedTurn(t)} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>{canCopyFailedTurn(t) ? "Copy to composer" : "Edit to resend"}</button>
                                )}
                              </div>
                              {draftRunning && (t.status === "draft_failed" || latestFailed) && retryable && (
                                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.55)", marginTop: 6 }}>
                                  Reply options are still generating. Wait for them or cancel them to retry.
                                </p>
                              )}
                            </div>
                            <TurnSources sources={t.sources} />
                          </>
                        );
                      })() : (() => {
                        const isThisTurnPending = Boolean(pendingTurnId) && (t.localKey === pendingTurnId || t.id === pendingTurnId);
                        const displayAssistantText = isThisTurnPending ? (pendingText || t.assistantText) : t.assistantText;
                        const pendingStreaming = isThisTurnPending && sending;
                        const hasCompleteBubble = Boolean(completeBubbleText(displayAssistantText));
                        const showBubbles = Boolean(displayAssistantText) && (!pendingStreaming || hasCompleteBubble);
                        const whisperBase = statusWhisperFor(pendingStatusCode) || "Thinking…";
                        const whisper = pendingStreaming && !showBubbles && whisperBase
                          ? (waitingSeconds >= 20 ? `${whisperBase} · ${waitingSeconds}s` : whisperBase)
                          : null;
                        const typingLabel = whisper || humanStatusLabel(pendingStatusCode);
                        return (
                          <div style={{ maxWidth: "65ch" }} aria-busy={pendingStreaming ? true : undefined}>
                            {showBubbles ? (
                              <AssistantBubbles
                                text={displayAssistantText}
                                hasCard={Boolean(t.card)}
                                settled={t.status === "complete" && !isThisTurnPending}
                                createdAt={t.createdAt}
                                onQuote={quoteAssistantBubble}
                                animateBubbles={isThisTurnPending}
                                prefersReducedMotion={prefersReducedMotion}
                                paceBubbles={isThisTurnPending || liveReplyKeysRef.current.has(t.localKey)}
                                streaming={pendingStreaming}
                                onPacingDone={() => liveReplyKeysRef.current.delete(t.localKey)}
                                onCopiedFromMenu={() => toast("Copied to clipboard", "success")}
                              />
                            ) : null}
                            {pendingStreaming && !showBubbles && (
                              <motion.div
                                key="inline-typing"
                                initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
                                animate={{ opacity: 1, scale: 1 }}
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
                            )}
                            {t.card || (t.status === "drafting" && !!t.previewCard) ? (
                              <ChatReplyCard
                                turnId={t.id}
                                card={t.card || t.previewCard}
                                preview={t.status === "drafting"}
                                privateSession={isIncognito}
                                onMarkSent={isIncognito ? undefined : handleMarkSentReply}
                                onMore={draftRunning || sending || preparing ? undefined : (tone, optionIndex) => void executeSend({
                                  overrideText: "More like this", overrideAttachments: [], overrideQuote: null, clearComposer: false,
                                  overrideRefine: { sourceTurnId: t.id, tone, optionIndex },
                                })}
                                onQuoteBubble={(q) => {
                                  applyQuoteReply(q);
                                  textareaRef.current?.focus();
                                }}
                                onRefine={draftRunning ? undefined : (r) => {
                                  applyRefine(r);
                                  textareaRef.current?.focus();
                                  haptics.light();
                                }}
                              />
                            ) : null}
                            {t.status === "drafting" && (
                              <DraftProgress
                                hasPreview={!!t.previewCard}
                                startedAt={t.draftStartedAt || (t.createdAt && Number.isFinite(Date.parse(t.createdAt)) ? Date.parse(t.createdAt) : undefined)}
                                onCancel={() => void cancelDraft(t)}
                                busy={draftCancelBusyKey === t.localKey}
                                error={draftCancelError?.key === t.localKey ? draftCancelError.message : null}
                              />
                            )}
                            <TurnSources sources={t.sources} />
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

      <AnimatePresence>
        {editingThreadNote && activeThreadId && (
          <motion.div
            key="thread-note-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, zIndex: 92, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
            onClick={() => { if (!threadNoteBusy && threadNoteDraft.trim() === threadNoteInitial.trim()) closeThreadNote(); }}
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
              onKeyDown={(e) => { if (e.key === "Escape") closeThreadNote(); }}
              style={{ width: "100%", maxWidth: 390, backgroundColor: "#FDFAF5", borderRadius: 16, padding: 16, boxShadow: "0 14px 40px rgba(26,18,8,0.2)" }}
            >
              <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em", color: "#1A1208", margin: 0 }}>Thread context</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.58)", marginTop: 3 }}>
                Background just for this chat — who it’s about, screenshot side corrections, or what you want.
              </p>
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {[
                  "My texts are on the left",
                  "My texts are on the right",
                  "Snapchat: Me = me",
                ].map((chip) => {
                  const active = threadNoteDraft.includes(chip);
                  return (
                    <button
                      key={chip}
                      type="button"
                      disabled={threadNoteBusy}
                      onClick={() => {
                        haptics.light();
                        setThreadNoteDraft((cur) => {
                          if (cur.includes(chip)) return cur.replace(chip, "").replace(/\s*\n\s*\n/g, "\n").trim();
                          const next = cur.trim() ? `${cur.trim()}\n${chip}` : chip;
                          return next.slice(0, 500);
                        });
                      }}
                      className="cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors"
                      style={{
                        border: "none",
                        backgroundColor: active ? "#1A1208" : "#F5EFE6",
                        color: active ? "#FDFAF5" : "rgba(26,18,8,0.72)",
                        boxShadow: active ? "none" : "0 0 0 1px rgba(26,18,8,0.09)",
                      }}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>
              <textarea
                autoFocus
                rows={3}
                maxLength={500}
                disabled={threadNoteBusy}
                value={threadNoteDraft}
                onChange={(e) => { setThreadNoteDraft(e.target.value); if (threadNoteError) setThreadNoteError(null); }}
                placeholder="e.g., Maya from Hinge, met last Friday, keep it low-key…"
                style={{ width: "100%", marginTop: 10, borderRadius: 10, border: "1px solid #E8E0D4", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", backgroundColor: "#fff", resize: "vertical" }}
              />
              {threadNoteError && (
                <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{threadNoteError}</p>
              )}
              <div className="flex gap-2 mt-3">
                <button type="button" disabled={threadNoteBusy} onClick={closeThreadNote} className="cursor-pointer flex-1" style={{ height: 36, borderRadius: 9, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", opacity: threadNoteBusy ? 0.5 : 1 }}>Cancel</button>
                <button
                  type="button"
                  disabled={threadNoteBusy}
                  onClick={() => void saveThreadNote()}
                  className="cursor-pointer flex-1" style={{ height: 36, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, opacity: threadNoteBusy ? 0.6 : 1 }}
                >
                  {threadNoteBusy ? "Saving…" : "Save"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {leaveModalOpen && (
          <motion.div
            key="leave-incognito-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            style={{ position: "fixed", inset: 0, zIndex: 90, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
            onClick={cancelLeaveConfirm}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label={leaveModalRestart ? "Start a new incognito chat" : "Leave incognito chat"}
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.key === "Escape") cancelLeaveConfirm(); }}
              style={{ width: "100%", maxWidth: 380, backgroundColor: "#FDFAF5", borderRadius: 14, padding: 16 }}
            >
              <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>{leaveModalRestart ? "Start a new incognito chat?" : "Leave incognito chat?"}</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8 }}>
                {leaveModalRestart ? "This clears the current incognito chat. Messages, draft, and images are discarded." : "This chat won’t be saved. Leaving discards it."}
              </p>
              <div className="flex gap-2 mt-4">
                <button type="button" autoFocus onClick={cancelLeaveConfirm} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 9, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>{leaveModalRestart ? "Cancel" : "Stay"}</button>
                <button type="button" onClick={confirmLeave} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>{leaveModalRestart ? "Start new chat" : "Leave chat"}</button>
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
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              style={{ position: "relative", width: "min(92vw, 504px)", maxWidth: "92vw", backgroundColor: "#FDFAF5", borderRadius: 18, padding: 12 }}
            >
              <div style={{ position: "relative", width: "100%" }}>
                <div style={{ width: "100%", height: "min(62vh, 520px)", borderRadius: 12, overflow: "hidden", backgroundColor: "#F5EFE6" }}>
                  <R2Image srcOrKey={lightbox.keys[lightbox.idx]} alt={`Chat screenshot ${lightbox.idx + 1}`} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 12, display: "block" }} />
                </div>
                {lightbox.keys.length > 1 && lightbox.idx > 0 && (
                  <button
                    type="button"
                    onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx - 1 })}
                    aria-label="Previous image"
                    className="cursor-pointer flex items-center justify-center rounded-full"
                    style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", zIndex: 2, width: 44, height: 44, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none", boxShadow: "0 2px 8px rgba(0,0,0,0.18)" }}
                  >
                    <ChevronLeft size={20} />
                  </button>
                )}
                {lightbox.keys.length > 1 && lightbox.idx < lightbox.keys.length - 1 && (
                  <button
                    type="button"
                    onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx + 1 })}
                    aria-label="Next image"
                    className="cursor-pointer flex items-center justify-center rounded-full"
                    style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", zIndex: 2, width: 44, height: 44, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none", boxShadow: "0 2px 8px rgba(0,0,0,0.18)" }}
                  >
                    <ChevronRight size={20} />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 mt-3">
                {lightbox.keys.length > 1 ? (
                  <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.6)", paddingLeft: 4 }}>
                    {lightbox.idx + 1} / {lightbox.keys.length}
                  </span>
                ) : <span />}
                <button type="button" onClick={() => setLightbox(null)} className="cursor-pointer px-5" style={{ height: 44, borderRadius: 12, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600 }}>Close</button>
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
  const placeholder = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    const node = placeholder.current;
    if (!node || nearby) return;
    if (typeof IntersectionObserver === "undefined") { setNearby(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNearby(true);
        observer.disconnect();
      }
    }, { rootMargin: "600px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nearby, srcOrKey]);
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
    <div ref={placeholder} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }} role="button" tabIndex={0} aria-label={`Open image ${index + 1} of ${total}`} style={{ cursor: "pointer", width: 120, height: 90, backgroundColor: "#EFE6DA", borderRadius: 10 }}>
      {nearby && <R2Image srcOrKey={srcOrKey} alt={`Screenshot ${index + 1}`} onLoad={onImageLoad} style={{ width: 120, height: 90, borderRadius: 10, objectFit: "cover", border: "1px solid #E8E0D4" }} />}
    </div>
  );
}

function DesktopThreadList(props: { threads: ChatThreadSummary[]; activeId: string | null; hasMore: boolean; onLoadMore: () => void; loading: boolean; error?: string | null; onRetry?: () => void; onOpen: (id: string) => void; onNew: () => void; onNewIncognito: () => void; onRename: (id: string, t: string) => Promise<void>; onDelete: (id: string) => Promise<void>; deletingId: string | null }) {
  const [searchQuery, setSearchQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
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

  const saveRename = async () => {
    if (!renaming || renameBusy) return;
    const t = renaming.title.trim();
    if (t.length < 1 || t.length > 56) { setRenameError("Use 1–56 characters."); return; }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await props.onRename(renaming.id, t);
      setRenaming(null);
      setRenameError(null);
    } catch {
      setRenameError("Couldn’t save. Try again.");
    } finally {
      setRenameBusy(false);
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const filteredThreads = q ? props.threads.filter((t) => t.title.toLowerCase().includes(q)) : props.threads;

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
      <div style={{ padding: "12px 10px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          className="flex items-center"
          style={{
            gap: 2,
            padding: 2,
            borderRadius: 12,
            backgroundColor: "rgba(26,18,8,0.05)",
            boxShadow: "inset 0 0 0 1px rgba(26,18,8,0.035)",
          }}
        >
          <NavLink label="Chat" active to="/chat" />
          <NavLink label="Quick" to="/quick" />
        </div>
        <button
          type="button"
          onClick={props.onNew}
          className="cursor-pointer flex items-center justify-center gap-1.5 transition-all duration-150 hover:bg-[#2A2015] active:scale-[0.985]"
          style={{
            height: 38,
            borderRadius: 11,
            border: "none",
            backgroundColor: "#1A1208",
            color: "#FFFFFF",
            boxShadow: "0 1px 2px rgba(26,18,8,0.18), inset 0 1px 0 rgba(255,255,255,0.07)",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13.5,
            fontWeight: 600,
            letterSpacing: "-0.01em",
          }}
        >
          <Plus size={15} strokeWidth={2.3} /> New chat
        </button>
        <div
          className="relative flex items-center gap-2 transition-colors focus-within:bg-white"
          style={{
            height: 36,
            padding: "0 10px",
            borderRadius: 9,
            backgroundColor: "#F5EFE6",
            boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
          }}
        >
          <Search size={14} strokeWidth={1.8} color="rgba(26,18,8,0.42)" className="shrink-0" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats…"
            aria-label="Search chats"
            className="flex-1 min-w-0 h-full bg-transparent outline-none text-[13px] text-[#1A1208] placeholder:text-[#7D6F61] [&::-webkit-search-cancel-button]:hidden"
            style={{ fontFamily: "'DM Sans', sans-serif", border: "none" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="cursor-pointer shrink-0 flex items-center justify-center rounded-md transition-all hover:bg-black/5 active:scale-90"
              style={{ width: 24, height: 24, marginRight: -4, border: "none", background: "none", color: "#6B5E52", padding: 0 }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      <nav aria-label="Saved chats" className="flex-1 overflow-y-auto" style={{ padding: "2px 8px 8px" }}>
        {props.loading && props.threads.length === 0 ? (
          <div role="status" aria-label="Loading chats" className="flex flex-col gap-1.5" style={{ padding: "2px 0" }}>
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                style={{
                  padding: "8px 8px",
                  borderRadius: 10,
                  backgroundColor: i === 0 ? "#F5E8E0" : "transparent",
                }}
              >
                <div
                  className="animate-pulse"
                  style={{ height: 12, width: `${68 - i * 9}%`, borderRadius: 6, backgroundColor: "rgba(26,18,8,0.11)" }}
                />
                <div
                  className="animate-pulse"
                  style={{ height: 8, width: 46, borderRadius: 5, backgroundColor: "rgba(26,18,8,0.06)", marginTop: 6 }}
                />
              </div>
            ))}
          </div>
        ) : props.error && props.threads.length === 0 ? (
          <div
            role="alert"
            style={{
              margin: "4px 2px",
              padding: 10,
              borderRadius: 11,
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "#A8401C", margin: 0 }}>
              {props.error}
            </p>
            {props.onRetry && (
              <button
                type="button"
                onClick={props.onRetry}
                disabled={props.loading}
                className="cursor-pointer mt-2 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{
                  height: 30,
                  padding: "0 12px",
                  borderRadius: 8,
                  border: "none",
                  backgroundColor: "#FDFAF5",
                  boxShadow: "0 0 0 1px rgba(26,18,8,0.09)",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12,
                  fontWeight: 600,
                  color: "#1A1208",
                  opacity: props.loading ? 0.5 : 1,
                }}
              >
                Retry
              </button>
            )}
          </div>
        ) : filteredThreads.length === 0 ? (
          <div className="flex flex-col items-center text-center" style={{ padding: "20px 12px", gap: 6 }}>
            <span
              className="flex items-center justify-center"
              style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: "#F5EFE6", color: "#C8522A" }}
            >
              <Search size={15} strokeWidth={1.9} />
            </span>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.45, color: "rgba(26,18,8,0.55)", margin: 0 }}>
              {q ? (props.hasMore ? "No matches in loaded chats yet." : "No matching chats") : "No saved chats yet"}
            </p>
          </div>
        ) : (
          filteredThreads.map((t) => {
            const active = props.activeId === t.id;
            const menuOpen = menuFor === t.id;
            const stamp = formatTimeAgo(t.updated_at);
            return (
              <div key={t.id} style={{ position: "relative" }}>
                <div
                  className="group flex items-center transition-all duration-150 hover:bg-[#F5E8E0]/65"
                  style={{
                    gap: 2,
                    borderRadius: 10,
                    backgroundColor: active ? "#F5E8E0" : "transparent",
                    boxShadow: active ? "inset 0 0 0 1px rgba(168,64,28,0.09)" : "inset 0 0 0 1px transparent",
                    opacity: props.deletingId === t.id ? 0.55 : 1,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => { setMenuFor(null); props.onOpen(t.id); }}
                    aria-label={`Open chat ${t.title}`}
                    aria-current={active ? "page" : undefined}
                    className="cursor-pointer flex-1 text-left min-w-0 origin-left transition-transform active:scale-[0.99]"
                    style={{ background: "none", border: "none", padding: "7px 4px 7px 10px", borderRadius: 10 }}
                  >
                    <span
                      className="block truncate"
                      style={{
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 13.5,
                        fontWeight: active ? 600 : 500,
                        color: "#1A1208",
                        lineHeight: 1.28,
                        letterSpacing: "-0.01em",
                      }}
                    >
                      {t.title}
                    </span>
                    {stamp && (
                      <span
                        className="flex items-center gap-1"
                        style={{
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 10.5,
                          color: active ? "rgba(158,59,26,0.7)" : "rgba(26,18,8,0.45)",
                          marginTop: 1.5,
                          lineHeight: 1.2,
                        }}
                      >
                        <Clock size={10} strokeWidth={2} /> {stamp.replace(/^Just now$/, "just now")}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setDeleteError(null); setMenuFor(menuOpen ? null : t.id); }}
                    aria-label={`Chat options for ${t.title}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    className={`cursor-pointer flex items-center justify-center shrink-0 rounded-lg transition-all hover:bg-black/5 active:scale-90 ${
                      menuOpen
                        ? "opacity-100"
                        : active
                          ? "opacity-60 group-hover:opacity-100 group-focus-within:opacity-100"
                          : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                    }`}
                    style={{
                      width: 30,
                      height: 30,
                      marginRight: 4,
                      border: "none",
                      background: menuOpen ? "rgba(26,18,8,0.07)" : "none",
                      color: "#6B5E52",
                    }}
                  >
                    <MoreHorizontal size={16} />
                  </button>
                </div>
                {menuOpen && (
                  <div
                    role="menu"
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: "absolute",
                      right: 4,
                      top: 38,
                      zIndex: 40,
                      minWidth: 148,
                      padding: 4,
                      backgroundColor: "#FDFAF5",
                      boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 8px 24px rgba(26,18,8,0.14)",
                      borderRadius: 12,
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="cursor-pointer w-full flex items-center gap-2 text-left rounded-lg transition-colors hover:bg-[#F5E8E0]"
                      style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}
                      onClick={() => { setRenaming({ id: t.id, title: t.title }); setMenuFor(null); }}
                    >
                      <Pencil size={14} /> Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="cursor-pointer w-full flex items-center gap-2 text-left rounded-lg transition-colors hover:bg-[#FDF0F0]"
                      style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#A8401C" }}
                      onClick={() => { setConfirming({ id: t.id, title: t.title }); setMenuFor(null); }}
                    >
                      <Trash2 size={14} /> Delete
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        {renaming && (
          <div
            role="dialog"
            aria-label="Rename chat"
            style={{
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 2px 8px rgba(26,18,8,0.04)",
              borderRadius: 12,
              margin: "4px 2px",
              padding: 10,
            }}
          >
            <label htmlFor="desktop-rename" className="sr-only">Chat title</label>
            <input
              id="desktop-rename"
              autoFocus
              value={renaming.title}
              maxLength={56}
              disabled={renameBusy}
              onChange={(e) => { setRenaming({ ...renaming, title: e.target.value }); if (renameError) setRenameError(null); }}
              onKeyDown={(e) => {
                if (e.key === "Escape") { if (!renameBusy) { setRenaming(null); setRenameError(null); } }
                if (e.key === "Enter") { e.preventDefault(); void saveRename(); }
              }}
              className="w-full outline-none transition-all focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/15"
              style={{ height: 36, borderRadius: 9, border: "1px solid #E8E0D4", padding: "0 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, backgroundColor: "#fff", color: "#1A1208" }}
            />
            {renameError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 5 }}>{renameError}</p>}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={() => { if (!renameBusy) { setRenaming(null); setRenameError(null); } }}
                disabled={renameBusy}
                className="cursor-pointer flex-1 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.72)", opacity: renameBusy ? 0.5 : 1 }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void saveRename()}
                disabled={renameBusy}
                className="cursor-pointer flex-1 transition-all hover:opacity-95 active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, opacity: renameBusy ? 0.6 : 1 }}
              >
                {renameBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}
        {confirming && (
          <div
            role="alertdialog"
            aria-label="Delete chat"
            style={{
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 2px 8px rgba(26,18,8,0.04)",
              borderRadius: 12,
              margin: "4px 2px",
              padding: 10,
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#1A1208", fontWeight: 600, margin: 0 }}>Delete “{confirming.title}”?</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.6)", marginTop: 4, lineHeight: 1.45 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
            {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 5 }}>{deleteError}</p>}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                autoFocus
                onClick={() => { setConfirming(null); setDeleteError(null); }}
                disabled={deleteBusy}
                className="cursor-pointer flex-1 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.72)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => {
                  const id = confirming.id;
                  setDeleteBusy(true);
                  setDeleteError(null);
                  void props.onDelete(id).then(() => setConfirming(null)).catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
                }}
                className="cursor-pointer flex-1 transition-all hover:opacity-95 active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, opacity: deleteBusy ? 0.6 : 1 }}
              >
                {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        )}
        {props.error && props.threads.length > 0 && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2"
            style={{ margin: "4px 2px", padding: "8px 10px", borderRadius: 10, backgroundColor: "#FBF7F0", boxShadow: "0 0 0 1px rgba(26,18,8,0.07)" }}
          >
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C" }}>{props.error}</span>
            {props.onRetry && (
              <button
                type="button"
                onClick={props.onRetry}
                disabled={props.loading}
                className="cursor-pointer shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 28, padding: "0 10px", borderRadius: 8, border: "none", backgroundColor: "#FDFAF5", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#1A1208", opacity: props.loading ? 0.5 : 1 }}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {props.hasMore && (
          <button
            type="button"
            onClick={props.onLoadMore}
            disabled={props.loading}
            className="cursor-pointer w-full mt-1.5 transition-all hover:bg-[#F5E8E0] active:scale-[0.99]"
            style={{
              height: 36,
              borderRadius: 10,
              border: "none",
              background: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              fontWeight: 600,
              color: "rgba(26,18,8,0.68)",
              opacity: props.loading ? 0.55 : 1,
            }}
          >
            {props.loading ? "Loading…" : "Load older chats"}
          </button>
        )}
      </nav>
      <div style={{ borderTop: "1px solid rgba(26,18,8,0.08)", padding: "8px 8px 10px", display: "flex", flexDirection: "column", gap: 2 }}>
        <button
          type="button"
          onClick={() => props.onNewIncognito()}
          className="cursor-pointer w-full flex items-center gap-2 rounded-lg px-2.5 text-left transition-all hover:bg-[#F5E8E0]/60 active:scale-[0.98]"
          style={{ height: 34, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.78)" }}
        >
          <Lock size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />
          <span className="truncate">Incognito chat</span>
        </button>
        <div className="grid grid-cols-2 gap-1">
          <FooterLink to="/settings/memory" label="Memory" icon={<Brain size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/voice" label="My Voice" icon={<Mic size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/history" label="History" icon={<HistoryIcon size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/settings" label="Settings" icon={<SettingsIcon size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
        </div>
      </div>
    </div>
  );
}

function NavLink({ label, to, active }: { label: string; to: string; active?: boolean }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(to)}
      aria-current={active ? "page" : undefined}
      className={`cursor-pointer flex-1 text-center transition-all duration-150 active:scale-[0.97] ${
        active ? "hover:bg-[#2A2015]" : "hover:bg-[#FDFAF5]/70"
      }`}
      style={{
        height: 34,
        borderRadius: 9,
        backgroundColor: active ? "#1A1208" : "transparent",
        color: active ? "#FFFFFF" : "rgba(26,18,8,0.6)",
        boxShadow: active ? "0 1px 2px rgba(26,18,8,0.18)" : "none",
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: "-0.01em",
        border: "none",
      }}
    >
      {label}
    </button>
  );
}

function FooterLink({ to, label, icon }: { to: string; label: string; icon: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(to)}
      className="cursor-pointer flex items-center gap-2 text-left rounded-lg transition-all hover:bg-[#F5E8E0]/60 active:scale-[0.98]"
      style={{
        height: 34,
        border: "none",
        background: "none",
        padding: "0 9px",
        minWidth: 0,
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 13,
        fontWeight: 500,
        color: "rgba(26,18,8,0.78)",
      }}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

function ThreadOverflowMenu({ onRename, onOpenNote, onDelete, currentTitle }: { onRename: (t: string) => Promise<void>; onOpenNote: () => void; onDelete: () => Promise<void>; currentTitle: string }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(currentTitle);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!open && !renaming && !confirming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || renameBusy || deleteBusy) return;
      setOpen(false);
      setRenaming(false);
      setRenameError(null);
      setConfirming(false);
    };
    const onClick = () => { if (open) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); };
  }, [open, renaming, confirming, renameBusy, deleteBusy]);

  const submitRename = async () => {
    if (renameBusy) return;
    const t = value.trim();
    if (t.length < 1 || t.length > 56) { setRenameError("Use 1–56 characters."); return; }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(t);
      setRenaming(false);
      setRenameError(null);
    } catch {
      setRenameError("Couldn’t save. Try again.");
    } finally {
      setRenameBusy(false);
    }
  };

  return (
    <div style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => {
          if (renameBusy || deleteBusy) return;
          if (renaming || confirming) { setRenaming(false); setConfirming(false); setOpen(false); setRenameError(null); } else setOpen((v) => !v);
        }}
        aria-label={open ? "Close chat options" : "Chat options"}
        aria-haspopup="menu"
        aria-expanded={open}
        className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#EFE6DA] active:scale-[0.94]"
        style={{ width: 34, height: 34, border: "none", background: "none", color: "#1A1208" }}
      >
        <MoreHorizontal size={18} />
      </button>
      {open && !renaming && !confirming && (
        <div role="menu" style={{ position: "absolute", top: 38, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 8px 24px rgba(26,18,8,0.14)", borderRadius: 11, minWidth: 156, padding: 4 }}>
          <button type="button" role="menuitem" onClick={() => { setValue(currentTitle); setRenameError(null); setRenaming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/60 rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}>
            <Pencil size={14} /> Rename
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpenNote(); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/60 rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}>
            <NotebookPen size={14} /> Thread context
          </button>
          <button type="button" role="menuitem" onClick={() => { setDeleteError(null); setConfirming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#FDF0F0] rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#A8401C" }}>
            <Trash2 size={14} /> Delete
          </button>
        </div>
      )}
      {renaming && (
        <div role="dialog" aria-label="Rename chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 12, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 260 }}>
          <label htmlFor="chat-rename" className="sr-only">Chat title</label>
          <input
            id="chat-rename"
            autoFocus
            value={value}
            disabled={renameBusy}
            onChange={(e) => { setValue(e.target.value); if (renameError) setRenameError(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void submitRename(); }
            }}
            style={{ width: "100%", height: 42, borderRadius: 10, border: "1px solid #E8E0D4", padding: "0 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, backgroundColor: "#fff" }}
          />
          {renameError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{renameError}</p>}
          <div className="flex gap-2 mt-2">
            <button type="button" disabled={renameBusy} onClick={() => { if (!renameBusy) { setRenaming(false); setRenameError(null); } }} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13, opacity: renameBusy ? 0.5 : 1 }}>Cancel</button>
            <button type="button" disabled={renameBusy} onClick={() => void submitRename()} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13, opacity: renameBusy ? 0.6 : 1 }}>{renameBusy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-label="Delete chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 14, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 280 }}>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", fontWeight: 600 }}>Delete “{currentTitle}”?</p>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.6)", marginTop: 6 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
          {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{deleteError}</p>}
          <div className="flex gap-2 mt-3">
            <button type="button" autoFocus onClick={() => { setConfirming(false); setDeleteError(null); }} disabled={deleteBusy} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13, opacity: deleteBusy ? 0.5 : 1 }}>Cancel</button>
            <button
              type="button"
              disabled={deleteBusy}
              onClick={() => {
                setDeleteBusy(true);
                setDeleteError(null);
                void onDelete().then(() => { setConfirming(false); setDeleteError(null); }).catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
              }}
              className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13, opacity: deleteBusy ? 0.6 : 1 }}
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


function DraftProgress({ startedAt, onCancel, error, busy, hasPreview }: { hasPreview: boolean; startedAt?: number; onCancel: () => void; error?: string | null; busy?: boolean }) {
  const fallbackStartRef = useRef(Date.now());
  const start = typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : fallbackStartRef.current;
  const [elapsed, setElapsed] = useState(() => Math.max(0, Math.floor((Date.now() - start) / 1000)));
  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  return (
    <div style={{ marginTop: 6, padding: "7px 11px", boxShadow: "0 0 0 1px rgba(26,18,8,0.08)", borderRadius: 11, backgroundColor: "#FDFAF5" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <TypingDots label="Generating reply options" />
        <span style={{ fontSize: 12.5, fontFamily: "'DM Sans', sans-serif", color: "rgba(26,18,8,0.72)" }}>
          {hasPreview ? "Writing more options" : "Writing replies"}{elapsed >= 10 ? ` · ${elapsed}s` : "…"}
          {!hasPreview && <span style={{ color: "rgba(26,18,8,0.46)" }}> · you can keep chatting</span>}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          style={{ marginLeft: "auto", border: "none", background: "transparent", padding: "4px 6px", cursor: busy ? "default" : "pointer", color: "#A8401C", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, opacity: busy ? 0.55 : 1 }}
        >
          {busy ? "Stopping…" : "Cancel"}
        </button>
      </div>
      {error && <p role="alert" style={{ marginTop: 4, fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginBottom: 0 }}>{error}</p>}
    </div>
  );
}
