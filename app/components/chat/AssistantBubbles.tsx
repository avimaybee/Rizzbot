import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Check, Copy, Reply } from "lucide-react";
import { haptics } from "../../utils/haptics";
import { bubbleLandingDelayMs, formatShortTime, splitAssistantBubbles } from "./chatHelpers";
import { MessageSurface, SwipeReplyWrap, type MessageAction } from "./MessageSurface";

/** Lightweight safe inline emphasis (**bold**, *italic*) so markdown symbols don't leak raw. */
export function renderInlineText(text: string): React.ReactNode {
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

export function TypingDots({ label }: { label?: string }) {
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

export function AssistantBubbles({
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
