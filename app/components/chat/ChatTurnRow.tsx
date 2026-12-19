import { motion } from "motion/react";
import { Check, Copy, Pencil, Reply } from "lucide-react";
import type { ReplyQuote } from "../../../services/chatApi";
import { ChatReplyCard } from "../quick/ChatReplyCard";
import {
  type RefineSelection,
  type UiTurn,
  completeBubbleText,
  failedCopyFor,
  humanStatusLabel,
  isRetryableFailure,
  statusWhisperFor,
} from "./chatHelpers";
import { MessageSurface, SwipeReplyWrap, type MessageAction } from "./MessageSurface";
import { AssistantBubbles, TypingDots } from "./AssistantBubbles";
import { TurnSources } from "./TurnSources";
import { ChatImage, DraftProgress } from "./DesktopSidebarControls";

export interface ChatTurnRowProps {
  turn: UiTurn;
  isLatest: boolean;
  isIncognito: boolean;
  sending: boolean;
  preparing: boolean;
  draftRunning: boolean;
  isEditing: boolean;
  editingDraft: string;
  editingBusy: boolean;
  editError: string | null;
  copiedUser: boolean;
  isThisTurnPending: boolean;
  pendingText: string;
  pendingStatusCode: string;
  waitingSeconds: number;
  isLiveReply: boolean;
  prefersReducedMotion: boolean | null;
  draftCancelBusy: boolean;
  draftCancelError: string | null;
  canCopyFailed: boolean;
  onQuote: (quote: ReplyQuote) => void;
  onRefine: (r: RefineSelection) => void;
  onImageLoad: () => void;
  onOpenLightbox: (keys: string[], idx: number) => void;
  onStartEdit: () => void;
  onChangeEditingDraft: (val: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onCopyUser: (announce?: boolean) => void;
  onRetryTurn: () => void;
  onReuseFailed: () => void;
  onCancelDraft: () => void;
  onMarkSent?: (sentText: string, original?: string) => Promise<boolean>;
  onMore?: (tone: string, optionIndex?: number) => void;
  onPacingDone: () => void;
  onCopiedToast: () => void;
}

export function ChatTurnRow(props: ChatTurnRowProps) {
  const { turn: t, isLatest, isIncognito, sending, preparing, draftRunning, prefersReducedMotion } = props;

  const quoteUser = () => {
    const snippet = t.userText.trim() || (t.attachments.length ? `Screenshot${t.attachments.length > 1 ? "s" : ""}` : "");
    if (!snippet) return;
    props.onQuote({ author: "You", text: snippet.slice(0, 400), turnId: t.id });
  };

  const quoteAssistantBubble = (chunk: string) => {
    const snippet = chunk.trim();
    if (!snippet) return;
    props.onQuote({ author: "Kai", text: snippet.slice(0, 400), turnId: t.id });
  };

  const userActions: MessageAction[] = [];
  if (!sending && t.status !== "pending") {
    userActions.push({ label: "Edit", icon: <Pencil size={14} />, ariaLabel: "Edit and rewind to here", onSelect: props.onStartEdit });
  }
  if (t.userText) {
    userActions.push({
      label: props.copiedUser ? "Copied" : "Copy",
      icon: props.copiedUser ? <Check size={14} /> : <Copy size={14} />,
      ariaLabel: "Copy your message",
      onSelect: () => props.onCopyUser(true),
    });
  }
  userActions.push({ label: "Reply", icon: <Reply size={14} />, ariaLabel: "Reply to your message", onSelect: quoteUser });

  const renderAssistantArea = () => {
    if (t.status === "failed" || t.status === "draft_failed") {
      if (t.failedCode === "aborted") {
        const stoppedText = completeBubbleText(t.assistantText || "");
        const isDraftStop = t.status === "draft_failed";
        const willRetry = isDraftStop || isLatest;
        const retryDisabled = willRetry ? (sending || draftRunning) : (sending || preparing);
        const retryButton = (
          <button
            type="button"
            onClick={props.onRetryTurn}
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
                onCopiedFromMenu={props.onCopiedToast}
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
              {(t.status === "draft_failed" || isLatest) && retryable ? (
                <button type="button" onClick={props.onRetryTurn} disabled={sending || draftRunning} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, opacity: sending || draftRunning ? 0.55 : 1 }}>Retry</button>
              ) : (
                <button type="button" onClick={props.onReuseFailed} className="cursor-pointer" style={{ height: 40, padding: "0 16px", borderRadius: 12, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>{props.canCopyFailed ? "Copy to composer" : "Edit to resend"}</button>
              )}
            </div>
            {draftRunning && (t.status === "draft_failed" || isLatest) && retryable && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.55)", marginTop: 6 }}>
                Reply options are still generating. Wait for them or cancel them to retry.
              </p>
            )}
          </div>
          <TurnSources sources={t.sources} />
        </>
      );
    }

    const displayAssistantText = props.isThisTurnPending ? (props.pendingText || t.assistantText) : t.assistantText;
    const pendingStreaming = props.isThisTurnPending && sending;
    const hasCompleteBubble = Boolean(completeBubbleText(displayAssistantText));
    const showBubbles = Boolean(displayAssistantText) && (!pendingStreaming || hasCompleteBubble);
    const whisperBase = statusWhisperFor(props.pendingStatusCode) || "Thinking…";
    const whisper = pendingStreaming && !showBubbles && whisperBase
      ? (props.waitingSeconds >= 20 ? `${whisperBase} · ${props.waitingSeconds}s` : whisperBase)
      : null;
    const typingLabel = whisper || humanStatusLabel(props.pendingStatusCode);

    return (
      <div style={{ maxWidth: "65ch" }} aria-busy={pendingStreaming ? true : undefined}>
        {showBubbles ? (
          <AssistantBubbles
            text={displayAssistantText}
            hasCard={Boolean(t.card)}
            settled={t.status === "complete" && !props.isThisTurnPending}
            createdAt={t.createdAt}
            onQuote={quoteAssistantBubble}
            animateBubbles={props.isThisTurnPending}
            prefersReducedMotion={prefersReducedMotion}
            paceBubbles={props.isThisTurnPending || props.isLiveReply}
            streaming={pendingStreaming}
            onPacingDone={props.onPacingDone}
            onCopiedFromMenu={props.onCopiedToast}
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
            onMarkSent={isIncognito ? undefined : props.onMarkSent}
            onMore={props.onMore}
            onQuoteBubble={props.onQuote}
            onRefine={draftRunning ? undefined : props.onRefine}
          />
        ) : null}
        {t.status === "drafting" && (
          <DraftProgress
            hasPreview={!!t.previewCard}
            startedAt={t.draftStartedAt || (t.createdAt && Number.isFinite(Date.parse(t.createdAt)) ? Date.parse(t.createdAt) : undefined)}
            onCancel={props.onCancelDraft}
            busy={props.draftCancelBusy}
            error={props.draftCancelError}
          />
        )}
        <TurnSources sources={t.sources} />
      </div>
    );
  };

  return (
    <motion.article
      data-turn={t.id}
      initial={prefersReducedMotion || !isLatest ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      style={{ marginBottom: 10 }}
    >
      {props.isEditing ? (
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
              value={props.editingDraft}
              maxLength={12_000}
              disabled={props.editingBusy}
              onChange={(e) => props.onChangeEditingDraft(e.target.value)}
              rows={3}
              onKeyDown={(e) => {
                if (e.key === "Escape") { if (!props.editingBusy) props.onCancelEdit(); return; }
                if (e.nativeEvent.isComposing) return;
                const isFinePointer = window.matchMedia("(pointer: fine)").matches;
                if (e.key === "Enter" && ((e.metaKey || e.ctrlKey) || (!e.shiftKey && isFinePointer))) {
                  e.preventDefault();
                  props.onSaveEdit();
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
            {props.editError && (
              <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{props.editError}</p>
            )}
            <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-[#E8E0D4]">
              <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.5)" }}>
                Resending rewinds chat to here · {props.editingDraft.length.toLocaleString()} / 12,000
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={props.editingBusy}
                  onClick={() => { if (!props.editingBusy) props.onCancelEdit(); }}
                  className="cursor-pointer px-3 py-1.5 rounded-full text-xs font-semibold"
                  style={{ border: "1px solid #E8E0D4", background: "transparent", color: "#1A1208", opacity: props.editingBusy ? 0.5 : 1 }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={props.editingBusy}
                  onClick={props.onSaveEdit}
                  className="cursor-pointer px-3.5 py-1.5 rounded-full text-xs font-semibold text-white"
                  style={{ border: "none", backgroundColor: "#A8401C", opacity: props.editingBusy ? 0.6 : 1 }}
                >
                  {props.editingBusy ? "Resending…" : "Save & resend"}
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
                    onClick={props.onStartEdit}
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
                    onClick={() => props.onCopyUser(false)}
                    aria-label="Copy your message"
                    title="Copy"
                    className="cursor-pointer flex items-center justify-center rounded-full hover:bg-[#EFE6DA]"
                    style={{ width: 26, height: 26, border: "none", background: "none", color: props.copiedUser ? "#58745A" : "rgba(26,18,8,0.42)" }}
                  >
                    {props.copiedUser ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={quoteUser}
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
                        onImageLoad={props.onImageLoad}
                        onOpen={() => props.onOpenLightbox(t.attachments, i)}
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
      {renderAssistantArea()}
    </motion.article>
  );
}
