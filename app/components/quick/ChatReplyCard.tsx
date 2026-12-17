import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import { Check, Copy, Pencil, Reply, ChevronRight, ChevronLeft, Send, X } from "lucide-react";
import { ReplyHeroCard } from "./ReplyHeroCard";
import { ToneRail, type Tone } from "./ToneRail";
import { PickedTray, type PickedItem } from "./PickedTray";
import { FriendSummaryCard } from "./FriendSummaryCard";
import { useScrollFade } from "../../utils/useScrollFade";
import { haptics } from "../../utils/haptics";
import type { QuickAdviceResponse, SuggestionOption } from "../../../types";
import type { ReplyQuote } from "../../../services/chatApi";
import { buildCopyPayload } from "../../../services/quickAdvice";
import { saveFeedback } from "../../../services/feedbackService";
import { submitFeedback } from "../../../services/dbService";
import { useAppContext } from "../../app-context";

const toneOptions = [
  { key: "Real", help: null },
  { key: "Smooth", help: null },
  { key: "Playful", help: null },
  { key: "Bold", help: null },
  { key: "Your Style", help: "Uses your saved voice samples when available." },
] as const;

const toneKeyMap: Record<string, keyof QuickAdviceResponse["suggestions"]> = {
  Real: "real",
  Smooth: "smooth",
  Playful: "playful",
  Bold: "bold",
  "Your Style": "yourStyle",
};

const labelToKey: Record<string, string> = { Real: "real", Smooth: "smooth", Playful: "playful", Bold: "bold", "Your Style": "yourStyle" };

type FeedbackToneKey = "real" | "smooth" | "playful" | "bold" | "yourStyle";
const VALID_TONE_KEYS: readonly FeedbackToneKey[] = ["real", "smooth", "playful", "bold", "yourStyle"];

function safeToneKey(tone: string | undefined, fallback: FeedbackToneKey = "real"): FeedbackToneKey {
  if (!tone) return fallback;
  const mapped = labelToKey[tone] || tone.toLowerCase();
  return (VALID_TONE_KEYS as readonly string[]).includes(mapped) ? (mapped as FeedbackToneKey) : fallback;
}

interface ChatReplyCardProps {
  turnId: string;
  card: any;
  preview?: boolean;
  onRefine?: (ref: { sourceTurnId: string; tone?: string; optionIndex?: number; bubbleIndex?: number; label: string }) => void;
  onQuoteBubble?: (quote: ReplyQuote) => void;
  onCopyLine?: (text: string) => void;
  onMarkSent?: (text: string, tone: string) => void;
}

function toDeck(card: any): { suggestions: Record<string, SuggestionOption[]>; summary?: string; shouldWait?: boolean; extracted?: string[] } | null {
  if (!card || typeof card !== "object") return null;
  if (card.kind === "revision") return null;
  const suggestions = (card as any).suggestions;
  if (!suggestions || typeof suggestions !== "object") return null;
  return {
    suggestions: suggestions as Record<string, SuggestionOption[]>,
    summary: typeof (card as any).summary === "string" ? (card as any).summary : undefined,
    shouldWait: Boolean((card as any).shouldWait),
    extracted: Array.isArray((card as any).extractedUnrepliedMessages) ? (card as any).extractedUnrepliedMessages : [],
  };
}

function toRevision(card: any): { variations: Array<{ bubbles: Array<{ text: string; replyTo: string | null }> }>; sourceTone?: string; sourceOptionIndex?: number } | null {
  if (!card || (card as any).kind !== "revision") return null;
  const v = (card as any).variations;
  if (!Array.isArray(v)) return null;
  return { variations: v, sourceTone: (card as any).sourceTone, sourceOptionIndex: (card as any).sourceOptionIndex };
}

export function ChatReplyCard({ turnId, card, preview, onRefine, onQuoteBubble, onCopyLine, onMarkSent }: ChatReplyCardProps) {
  const { authUser, userId } = useAppContext();
  const prefersReducedMotion = useReducedMotion();
  const deck = toDeck(card);
  const [detail, setDetail] = useState(false);
  const [sheetTone, setSheetTone] = useState<"All" | Tone>("All");
  const [editingChoice, setEditingChoice] = useState<{ key: string; tone: Tone; text: string } | null>(null);
  const [lastCopiedChoice, setLastCopiedChoice] = useState<{ key: string; tone: string; text: string } | null>(null);
  const [markedSentKey, setMarkedSentKey] = useState<string | null>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const revision = toRevision(card);
  const [activeTone, setActiveTone] = useState<Tone>("Real");
  const [cursor, setCursor] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Record<string, { tone: string; variation: number; text: string }>>({});
  const [pickedCopied, setPickedCopied] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [showTip, setShowTip] = useState<string | null>(null);
  const [feedbackVotes, setFeedbackVotes] = useState<Record<string, "helpful" | "off">>({});
  const copyTimer = useRef<number | null>(null);
  const sentPromptTimer = useRef<number | null>(null);
  const pickedTimer = useRef<number | null>(null);
  const toneFade = useScrollFade();

  const pickedItems: PickedItem[] = useMemo(
    () => Object.entries(picked).map(([key, v]) => ({ key, tone: v.tone, text: v.text })),
    [picked]
  );

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      if (sentPromptTimer.current) window.clearTimeout(sentPromptTimer.current);
      if (pickedTimer.current) window.clearTimeout(pickedTimer.current);
    };
  }, []);

  const clearPickedTimer = () => {
    if (pickedTimer.current) {
      window.clearTimeout(pickedTimer.current);
      pickedTimer.current = null;
    }
  };

  const resetPickedCopied = () => {
    clearPickedTimer();
    setPickedCopied(false);
  };

  const copyText = async (text: string, key: string, okLabel = "Copied", meta?: { tone?: string }): Promise<boolean> => {
    if (!text) return false;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setCopyError("Couldn’t copy. Select the text to copy it.");
      return false;
    }
    haptics.light();
    setCopiedKey(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1500);
    if (onMarkSent && meta?.tone) {
      setLastCopiedChoice({ key, tone: meta.tone, text });
      if (sentPromptTimer.current) window.clearTimeout(sentPromptTimer.current);
      sentPromptTimer.current = window.setTimeout(() => setLastCopiedChoice((cur) => (cur?.key === key ? null : cur)), 6000);
    }
    void okLabel;
    if (onCopyLine && key.startsWith("bubble-")) onCopyLine(text);
    return true;
  };

  const handleMarkSent = (key: string, text: string, tone: string) => {
    haptics.success();
    setMarkedSentKey(key);
    setLastCopiedChoice(null);
    if (sentPromptTimer.current) window.clearTimeout(sentPromptTimer.current);
    onMarkSent?.(text, tone);
    const suggestionType = safeToneKey(tone);
    if (userId) {
      void submitFeedback({
        user_id: userId,
        source: "chat_sent",
        suggestion_type: suggestionType,
        rating: 1,
        metadata: { turnId, tone, sentText: text.slice(0, 240) },
      }).catch(() => {});
    }
  };

  const recordFeedback = (toneName: string, variation: number, rating: "helpful" | "off", bubbleIdx: number, suggestionType: FeedbackToneKey) => {
    const key = `fb-${toneName}-${variation}-${bubbleIdx}`;
    if (feedbackVotes[key] === rating) return;
    haptics.light();
    setFeedbackVotes((prev) => ({ ...prev, [key]: rating }));
    if (authUser?.uid) {
      saveFeedback(authUser.uid, {
        source: "chat",
        suggestionType,
        rating,
        recommendedAction: deck?.summary || "",
      });
    }
    if (userId) {
      void submitFeedback({
        user_id: userId,
        source: "chat",
        suggestion_type: suggestionType,
        rating: rating === "helpful" ? 1 : -1,
        metadata: {
          turnId,
          tone: toneName,
          variation,
          bubble: bubbleIdx,
        },
      }).catch(() => {});
    }
  };

  if (revision) {
    const variations = revision.variations;
    const variationIdx = variations.length ? (cursor[`rev-${turnId}`] || 0) % variations.length : 0;
    const current = variations.length ? variations[variationIdx] : null;
    const revisedBubbles = current ? current.bubbles.map((b) => ({ text: b.text, replyTo: b.replyTo ?? null })) : [];
    const revisedText = revisedBubbles.map((b) => b.text).join("\n");
    const revisedOption: SuggestionOption | null = current
      ? { replies: [], conversationHook: "", bubbles: revisedBubbles, text: revisedText }
      : null;
    const revisionToneKey = safeToneKey(revision.sourceTone, "real");

    const quoteRevision = (bubbleText: string, bubbleIdx?: number) => {
      if (!onQuoteBubble) return;
      haptics.light();
      const suffix = variations.length > 1 ? ` #${variationIdx + 1}` : "";
      onQuoteBubble({
        author: `Kai (Revised${suffix})`,
        text: bubbleText.slice(0, 400),
        turnId,
        tone: revisionToneKey,
        optionIndex: variationIdx,
        ...(typeof bubbleIdx === "number" ? { bubbleIndex: bubbleIdx } : {}),
      });
    };

    const refineRevision = (bubbleIdx?: number) => {
      if (!onRefine) return;
      haptics.light();
      const lineSuffix = typeof bubbleIdx === "number" ? `, line ${bubbleIdx + 1}` : "";
      onRefine({
        sourceTurnId: turnId,
        tone: revisionToneKey,
        optionIndex: variationIdx,
        ...(typeof bubbleIdx === "number" ? { bubbleIndex: bubbleIdx } : {}),
        label: `Refining Revised · Option ${variationIdx + 1}${lineSuffix}`,
      });
    };

    return (
      <section aria-label="Revised reply" className="mt-2 rounded-[14px] bg-[#FDFAF5] p-3" style={{ boxShadow: "0 0 0 1px rgba(26,18,8,0.085), 0 1px 2px rgba(26,18,8,0.035)" }}>
        <div className="flex items-center justify-between gap-2" style={{ marginBottom: 6 }}>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 600, letterSpacing: "0.09em", textTransform: "uppercase", color: "rgba(26,18,8,0.52)", margin: 0 }}>
            Revised reply
          </p>
          {variations.length > 1 && (
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.48)", whiteSpace: "nowrap" }}>
              {variationIdx + 1}/{variations.length}
            </span>
          )}
        </div>
        {revisedOption ? (
          <>
            <ReplyHeroCard
              selectedOption={revisedOption}
              optionCount={variations.length}
              activeTone="Revised"
              cursor={variationIdx}
              copiedKey={copiedKey}
              prefersReducedMotion={prefersReducedMotion}
              hideCopyAllBar
              showCopyIcon
              noTopMargin
              onCopy={(text, key) => void copyText(text, key, "Copied", { tone: revision.sourceTone || "Real" })}
              onFeedback={(rating, idx) => recordFeedback("Revised", variationIdx, rating, idx, revisionToneKey)}
              feedbackVotes={feedbackVotes}
              onQuoteBubble={onQuoteBubble ? (bubbleText, idx) => quoteRevision(bubbleText, idx) : undefined}
              onRefine={onRefine ? (_bubbleText, idx) => refineRevision(idx) : undefined}
              onSelectVariation={(i) => { haptics.light(); setCursor((p) => ({ ...p, [`rev-${turnId}`]: i })); }}
              onDragEnd={({ offset, velocity }) => {
                if (variations.length <= 1) return;
                const flick = Math.abs(offset.x) > 56 || (Math.abs(offset.x) > 24 && Math.abs(velocity.x) > 500);
                if (!flick) return;
                const dir = offset.x < 0 ? 1 : -1;
                setCursor((p) => ({ ...p, [`rev-${turnId}`]: (variationIdx + dir + variations.length) % variations.length }));
              }}
            />
            {(onQuoteBubble || onRefine) && (
              <div className="mt-2 pt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E8E0D4]">
                {onQuoteBubble && (
                  <button
                    type="button"
                    onClick={() => quoteRevision(revisedText)}
                    className="cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                    style={{ height: 32, borderRadius: 8, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", padding: "0 10px" }}
                  >
                    <Reply size={12} strokeWidth={2.2} color="#C8522A" />
                    Reply to this
                  </button>
                )}
                {onRefine && (
                  <button
                    type="button"
                    onClick={() => refineRevision()}
                    className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                    style={{ height: 32, borderRadius: 8, border: "none", backgroundColor: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#9E3B1A", padding: "0 8px" }}
                  >
                    Refine
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.5)" }}>No revised lines saved.</p>
        )}
        {copyError && !copiedKey && (
          <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{copyError}</p>
        )}
      </section>
    );
  }

  if (!deck) return null;
  const hasOptions = (key: Tone) => {
    const sk = toneKeyMap[key];
    const list = (deck.suggestions as any)?.[sk];
    return Array.isArray(list) && list.length > 0;
  };
  const resolvedTone: Tone = hasOptions(activeTone) ? activeTone : ((toneOptions.map((t) => t.key).find((k) => hasOptions(k as Tone)) as Tone) || "Real");
  const skey = toneKeyMap[resolvedTone];
  const options: SuggestionOption[] = Array.isArray((deck.suggestions as any)?.[skey]) ? (deck.suggestions as any)[skey] : [];
  const cur = cursor[resolvedTone] || 0;
  const selected = options.length ? options[cur % options.length] : null;

  const choices = toneOptions.flatMap(({ key }) => {
    const list = deck.suggestions[toneKeyMap[key]];
    return Array.isArray(list) ? list.map((option, index) => ({
      tone: key, index, text: buildCopyPayload(option),
    })).filter(item => item.text) : [];
  });

  const renderChoice = ({ tone, index, text }: typeof choices[number]) => {
    const key = `choice-${tone}-${index}`;
    const copied = copiedKey === key;
    const isEditing = editingChoice?.key === key;
    const showSentPrompt = Boolean(onMarkSent && lastCopiedChoice?.key === key && markedSentKey !== key);
    const isMarkedSent = markedSentKey === key;

    if (isEditing) {
      return (
        <div className="kai-inline-edit" key={key}>
          <textarea
            autoFocus
            rows={2}
            value={editingChoice.text}
            onChange={(e) => setEditingChoice({ ...editingChoice, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); setEditingChoice(null); }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                const trimmed = editingChoice.text.trim();
                if (trimmed) {
                  void copyText(trimmed, key, "Copied", { tone });
                  setEditingChoice(null);
                }
              }
            }}
            aria-label={`Edit ${tone} ${index + 1} before copying`}
          />
          <div className="flex items-center justify-end gap-1.5 mt-1.5">
            <button
              type="button"
              onClick={() => setEditingChoice(null)}
              className="cursor-pointer px-2.5 rounded-md text-[12px] font-medium text-[#6B5E52] hover:bg-black/5"
              style={{ height: 28, border: "none", background: "transparent" }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!editingChoice.text.trim()}
              onClick={() => {
                const trimmed = editingChoice.text.trim();
                if (!trimmed) return;
                void copyText(trimmed, key, "Copied", { tone });
                setEditingChoice(null);
              }}
              className="cursor-pointer inline-flex items-center gap-1 px-2.5 rounded-md text-[12px] font-semibold text-white disabled:opacity-40"
              style={{ height: 28, border: "none", backgroundColor: "#A8401C" }}
            >
              <Copy size={12} /> Copy edited
            </button>
          </div>
        </div>
      );
    }

    return (
      <div key={key}>
        <div className="kai-choice" data-copied={copied ? "true" : undefined}>
          <button
            type="button"
            className="kai-choice-main"
            onClick={() => void copyText(text, key, "Copied", { tone })}
            aria-label={`Copy ${tone} ${index + 1}: ${text}`}
          >
            <span>{text}</span>
            {isMarkedSent ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#365a3c] shrink-0 mt-0.5">
                <Check size={13} strokeWidth={2.5} /> Sent
              </span>
            ) : copied ? (
              <Check size={15} color="#38704c" strokeWidth={2.4} style={{ marginTop: 2 }} />
            ) : (
              <Copy size={13.5} color="rgba(26,18,8,0.4)" style={{ marginTop: 3 }} />
            )}
          </button>
          <button
            type="button"
            className="kai-choice-icon"
            title="Edit before copying"
            aria-label={`Edit ${tone} ${index + 1} before copying`}
            onClick={() => {
              haptics.light();
              setEditingChoice({ key, tone, text });
            }}
          >
            <Pencil size={13.5} />
          </button>
          {!preview && (
            <button
              type="button"
              className="kai-choice-icon"
              title="Pick lines or refine"
              aria-label={`Open ${tone} ${index + 1} to pick or refine`}
              onClick={() => {
                sheet.current?.close();
                setActiveTone(tone);
                setCursor(prev => ({ ...prev, [tone]: index }));
                setDetail(true);
                requestAnimationFrame(() => back.current?.focus());
              }}
            >
              <ChevronRight size={15} />
            </button>
          )}
        </div>
        {showSentPrompt && (
          <div className="kai-choice-sent-bar">
            <span>Copied</span>
            <button
              type="button"
              className="kai-choice-sent-btn"
              onClick={() => handleMarkSent(key, lastCopiedChoice.text, lastCopiedChoice.tone)}
            >
              <Send size={10.5} /> I sent this
            </button>
          </div>
        )}
      </div>
    );
  };
  const feedback = <span className="sr-only" role="status">{copiedKey ? "Copied" : ""}</span>;
  const handleTogglePick = (bubbleIdx: number, text: string) => {
    const key = `pick-${resolvedTone}-${cur}-${bubbleIdx}`;
    haptics.light();
    setPicked((prev) => {
      if (prev[key]) { const n = { ...prev }; delete n[key]; return n; }
      return { ...prev, [key]: { tone: resolvedTone, variation: cur, text } };
    });
    resetPickedCopied();
  };

  const handleCopyPicked = async () => {
    if (!pickedItems.length) return;
    const ok = await copyText(pickedItems.map((p) => p.text).join("\n\n"), `picked-${turnId}`);
    if (ok) {
      setPickedCopied(true);
      clearPickedTimer();
      pickedTimer.current = window.setTimeout(() => {
        setPickedCopied(false);
        pickedTimer.current = null;
      }, 1500);
    }
  };

  const tray = <PickedTray
        items={pickedItems}
        copied={pickedCopied}
        onCopyAll={() => void handleCopyPicked()}
        onRemove={(key) => { setPicked((p) => { const n = { ...p }; delete n[key]; return n; }); resetPickedCopied(); }}
        onClear={() => { setPicked({}); resetPickedCopied(); }}
      />;
  const compact = !deck.summary && choices.length > 0;
  if (compact && !detail) {
    const availableTones = toneOptions.filter(({ key }) => choices.some((c) => c.tone === key));
    return (
      <section aria-label="Reply options" className="kai-choices">
        {choices.slice(0, 3).map(renderChoice)}
        {!preview && choices.length > 3 && <button className="kai-browse" ref={browse} type="button" aria-haspopup="dialog" onClick={() => {
          setSheetTone("All");
          sheet.current?.showModal();
          sheet.current?.querySelector(".kai-sheet-list")?.scrollTo(0, 0);
        }}>Browse all {choices.length} replies <ChevronRight size={14} /></button>}
        {feedback}
        {copyError && <p role="alert">{copyError}</p>}
        {tray}
        <dialog ref={sheet} className="kai-sheet" aria-label="All replies" onClick={e => {
          if (e.target === sheet.current) sheet.current.close();
        }}>
          <div className="kai-sheet-handle" aria-hidden="true" />
          <header>
            <strong>All replies · {choices.length}</strong>
            <button type="button" aria-label="Close replies" onClick={() => sheet.current?.close()}><X size={17} /></button>
          </header>
          {availableTones.length > 1 && (
            <div className="kai-sheet-tabs no-scrollbar" role="tablist" aria-label="Filter replies by vibe">
              <button
                type="button"
                className="kai-sheet-tab"
                aria-pressed={sheetTone === "All"}
                onClick={() => { haptics.light(); setSheetTone("All"); sheet.current?.querySelector(".kai-sheet-list")?.scrollTo(0, 0); }}
              >
                All
              </button>
              {availableTones.map(({ key }) => (
                <button
                  key={key}
                  type="button"
                  className="kai-sheet-tab"
                  aria-pressed={sheetTone === key}
                  onClick={() => { haptics.light(); setSheetTone(key); sheet.current?.querySelector(".kai-sheet-list")?.scrollTo(0, 0); }}
                >
                  {key}
                </button>
              ))}
            </div>
          )}
          <div className="kai-sheet-list">
            {toneOptions
              .filter(({ key }) => sheetTone === "All" || sheetTone === key)
              .map(({ key }) => {
                const group = choices.filter(choice => choice.tone === key);
                return group.length > 0 && <section key={key}><h3>{key}</h3>{group.map(renderChoice)}</section>;
              })}
          </div>
          {feedback}
          {copyError && <p role="alert">{copyError}</p>}
        </dialog>
      </section>
    );
  }

  const optionIdx = options.length ? cur % options.length : 0;

  const quoteActiveOption = (bubbleText?: string, bubbleIdx?: number) => {
    if (!onQuoteBubble || !selected) return;
    haptics.light();
    const toneKey = safeToneKey(resolvedTone);
    const label = `${resolvedTone} #${optionIdx + 1}`;
    const fullText = bubbleText || buildCopyPayload(selected);
    onQuoteBubble({
      author: `Kai (${label})`,
      text: fullText.slice(0, 400),
      turnId,
      tone: toneKey,
      optionIndex: optionIdx,
      ...(typeof bubbleIdx === "number" ? { bubbleIndex: bubbleIdx } : {}),
    });
  };

  const refineActiveOption = (bubbleIdx?: number) => {
    if (!onRefine || !selected) return;
    haptics.light();
    const toneKey = safeToneKey(resolvedTone);
    const lineSuffix = typeof bubbleIdx === "number" ? `, line ${bubbleIdx + 1}` : "";
    onRefine({
      sourceTurnId: turnId,
      tone: toneKey,
      optionIndex: optionIdx,
      ...(typeof bubbleIdx === "number" ? { bubbleIndex: bubbleIdx } : {}),
      label: `Refining ${resolvedTone} · Option ${optionIdx + 1}${lineSuffix}`,
    });
  };

  return (
    <div className="space-y-2 mt-1.5">
      <section
        aria-label="Reply options"
        style={{
          backgroundColor: "#FDFAF5",
          boxShadow: "0 0 0 1px rgba(26, 18, 8, 0.085), 0 1px 2px rgba(26, 18, 8, 0.035)",
          borderRadius: 14,
          padding: "8px 11px 10px",
        }}
      >
        {compact && <button className="kai-browse" style={{ minHeight: 28, padding: "0 2px", marginBottom: 2, fontSize: 12 }} type="button" ref={back} onClick={() => {
          setDetail(false);
          requestAnimationFrame(() => browse.current?.focus());
        }}><ChevronLeft size={14} /> All replies</button>}
        <ToneRail
          toneOptions={toneOptions}
          toneHasOptions={hasOptions}
          activeTone={resolvedTone}
          onSelectTone={(k) => { setActiveTone(k); haptics.light(); }}
          showStyleTooltip={showTip}
          onToggleStyleTooltip={(k) => setShowTip((p) => (p ? null : k))}
          onCloseStyleTooltip={() => setShowTip(null)}
          scrollFade={toneFade}
        />
        <ReplyHeroCard
          selectedOption={selected}
          optionCount={options.length}
          activeTone={resolvedTone}
          cursor={cur}
          copiedKey={copiedKey}
          prefersReducedMotion={prefersReducedMotion}
          hideCopyAllBar
          emptyMessage={!selected ? "No reply options came back for this message. Try asking again or adding more context." : undefined}
          onCopy={(text, key) => void copyText(text, key, "Copied", { tone: resolvedTone })}
          onTogglePick={(idx, text) => handleTogglePick(idx, text)}
          pickedKeys={picked}
          onFeedback={(rating, idx) => recordFeedback(resolvedTone, cur, rating, idx, safeToneKey(resolvedTone))}
          feedbackVotes={feedbackVotes}
          onQuoteBubble={onQuoteBubble ? (bubbleText, idx) => quoteActiveOption(bubbleText, idx) : undefined}
          onRefine={onRefine ? (_bubbleText, idx) => refineActiveOption(idx) : undefined}
          onSelectVariation={(i) => { haptics.light(); setCursor((p) => ({ ...p, [resolvedTone]: i })); }}
          onDragEnd={({ offset, velocity }) => {
            if (options.length <= 1) return;
            const flick = Math.abs(offset.x) > 56 || (Math.abs(offset.x) > 24 && Math.abs(velocity.x) > 500);
            if (!flick) return;
            const dir = offset.x < 0 ? 1 : -1;
            setCursor((p) => ({ ...p, [resolvedTone]: (cur + dir + options.length) % options.length }));
          }}
        />
        <div className="mt-2 pt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E8E0D4]">
          {onQuoteBubble && (
            <button
              type="button"
              onClick={() => quoteActiveOption()}
              disabled={!selected}
              className="cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
              style={{ height: 32, borderRadius: 8, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", padding: "0 10px" }}
            >
              <Reply size={12} strokeWidth={2.2} color="#C8522A" />
              Reply to this
            </button>
          )}
          {onRefine && (
            <button
              type="button"
              onClick={() => refineActiveOption()}
              disabled={!selected}
              className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
              style={{ height: 32, borderRadius: 8, border: "none", backgroundColor: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#9E3B1A", padding: "0 8px" }}
            >
              Refine
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!selected) return;
              const text = buildCopyPayload(selected);
              void copyText(text, `copyall-${resolvedTone}-${cur}`, "Copied", { tone: resolvedTone });
            }}
            disabled={!selected}
            className="cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-[0.98] ml-auto hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
            style={{
              height: 32,
              borderRadius: 8,
              border: "none",
              backgroundColor: copiedKey === `copyall-${resolvedTone}-${cur}` ? "#4A694D" : "#A8401C",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              fontWeight: 600,
              color: "#FFFFFF",
              padding: "0 12px",
            }}
          >
            {copiedKey === `copyall-${resolvedTone}-${cur}` ? <Check size={13} strokeWidth={2.5} /> : <Copy size={12.5} strokeWidth={2} />}
            {copiedKey === `copyall-${resolvedTone}-${cur}` ? "Copied" : "Copy"}
          </button>
        </div>
        {onMarkSent && lastCopiedChoice?.key === `copyall-${resolvedTone}-${cur}` && markedSentKey !== `copyall-${resolvedTone}-${cur}` && (
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[#EDF3ED] px-2.5 py-1.5 text-[12px] text-[#365a3c]">
            <span>Copied to clipboard</span>
            <button
              type="button"
              className="kai-choice-sent-btn"
              onClick={() => handleMarkSent(`copyall-${resolvedTone}-${cur}`, lastCopiedChoice.text, resolvedTone)}
            >
              <Send size={10.5} /> I sent this
            </button>
          </div>
        )}
      </section>
      {tray}
      {deck.summary ? (
        <FriendSummaryCard summary={deck.summary} shouldWait={Boolean(deck.shouldWait)} extractedUnrepliedMessages={deck.extracted || []} />
      ) : null}
      {copyError && !copiedKey && (
        <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{copyError}</p>
      )}
    </div>
  );
}
