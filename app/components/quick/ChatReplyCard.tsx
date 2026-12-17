import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import { Check, Copy, Reply } from "lucide-react";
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
  onRefine?: (ref: { sourceTurnId: string; tone?: string; optionIndex?: number; bubbleIndex?: number; label: string }) => void;
  onQuoteBubble?: (quote: ReplyQuote) => void;
  onCopyLine?: (text: string) => void;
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

export function ChatReplyCard({ turnId, card, onRefine, onQuoteBubble, onCopyLine }: ChatReplyCardProps) {
  const { authUser, userId } = useAppContext();
  const prefersReducedMotion = useReducedMotion();
  const deck = toDeck(card);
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
  const pickedTimer = useRef<number | null>(null);
  const toneFade = useScrollFade();

  const pickedItems: PickedItem[] = useMemo(
    () => Object.entries(picked).map(([key, v]) => ({ key, tone: v.tone, text: v.text })),
    [picked]
  );

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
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

  const copyText = async (text: string, key: string, okLabel = "Copied"): Promise<boolean> => {
    if (!text) return false;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setCopyError("Couldn’t copy. Select the text to copy it.");
      return false;
    }
    setCopiedKey(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1500);
    void okLabel;
    if (onCopyLine && key.startsWith("bubble-")) onCopyLine(text);
    return true;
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
      <section aria-label="Revised reply" className="mt-3 rounded-[20px] bg-[#FDFAF5] border border-[#E8E0D4] p-4">
        <div className="flex items-center justify-between gap-2" style={{ marginBottom: 8 }}>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "rgba(26,18,8,0.55)", margin: 0 }}>
            Revised reply
          </p>
          {variations.length > 1 && (
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.45)", whiteSpace: "nowrap" }}>
              {variationIdx + 1} / {variations.length}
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
              onCopy={(text, key) => void copyText(text, key)}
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
              <div className="mt-3 pt-2.5 flex flex-wrap items-center gap-2 border-t border-[#E8E0D4]">
                {onQuoteBubble && (
                  <button
                    type="button"
                    onClick={() => quoteRevision(revisedText)}
                    className="cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                    style={{ height: 38, borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", padding: "0 13px" }}
                  >
                    <Reply size={13} strokeWidth={2.2} color="#C8522A" />
                    Reply to this
                  </button>
                )}
                {onRefine && (
                  <button
                    type="button"
                    onClick={() => refineRevision()}
                    className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                    style={{ height: 38, borderRadius: 10, border: "none", backgroundColor: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#9E3B1A", padding: "0 10px" }}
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
    <div className="space-y-3">
      <section
        aria-label="Reply options"
        style={{
          backgroundColor: "#FDFAF5",
          border: "1px solid rgba(26, 18, 8, 0.09)",
          borderRadius: 18,
          padding: "12px 14px 14px",
        }}
      >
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
          onCopy={(text, key) => void copyText(text, key)}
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
        <div className="mt-3 pt-2.5 flex flex-wrap items-center gap-2 border-t border-[#E8E0D4]">
          {onQuoteBubble && (
            <button
              type="button"
              onClick={() => quoteActiveOption()}
              disabled={!selected}
              className="cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
              style={{ height: 38, borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#F5EFE6", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", padding: "0 13px" }}
            >
              <Reply size={13} strokeWidth={2.2} color="#C8522A" />
              Reply to this
            </button>
          )}
          {onRefine && (
            <button
              type="button"
              onClick={() => refineActiveOption()}
              disabled={!selected}
              className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
              style={{ height: 38, borderRadius: 10, border: "none", backgroundColor: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#9E3B1A", padding: "0 10px" }}
            >
              Refine
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (!selected) return;
              const text = buildCopyPayload(selected);
              void copyText(text, `copyall-${resolvedTone}-${cur}`);
            }}
            disabled={!selected}
            className="cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-all active:scale-[0.98] ml-auto max-[379px]:ml-0 max-[379px]:w-full hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
            style={{
              height: 38,
              borderRadius: 10,
              border: "none",
              backgroundColor: copiedKey === `copyall-${resolvedTone}-${cur}` ? "#58745A" : "#A8401C",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              fontWeight: 600,
              color: "#FFFFFF",
              padding: "0 14px",
            }}
          >
            {copiedKey === `copyall-${resolvedTone}-${cur}` ? <Check size={14} strokeWidth={2.5} /> : <Copy size={13} strokeWidth={2} />}
            {copiedKey === `copyall-${resolvedTone}-${cur}` ? "Copied" : "Copy reply"}
          </button>
        </div>
      </section>
      <PickedTray
        items={pickedItems}
        copied={pickedCopied}
        onCopyAll={() => void handleCopyPicked()}
        onRemove={(key) => { setPicked((p) => { const n = { ...p }; delete n[key]; return n; }); resetPickedCopied(); }}
        onClear={() => { setPicked({}); resetPickedCopied(); }}
      />
      {deck.summary ? (
        <FriendSummaryCard summary={deck.summary} shouldWait={Boolean(deck.shouldWait)} extractedUnrepliedMessages={deck.extracted || []} />
      ) : null}
      {copyError && !copiedKey && (
        <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{copyError}</p>
      )}
    </div>
  );
}
