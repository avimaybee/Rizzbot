import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { Check, ChevronLeft, ChevronRight, Copy, CornerDownRight, Pencil, Plus, Reply, MoreHorizontal, ThumbsDown, ThumbsUp } from "lucide-react";
import type { SuggestionOption } from "../../../types";

interface ReplyHeroCardProps {
  selectedOption: SuggestionOption | null;
  optionCount: number;
  activeTone: string;
  cursor: number;
  copiedKey: string | null;
  prefersReducedMotion: boolean | null;
  onCopy: (text: string, key: string) => void;
  onSelectVariation: (i: number) => void;
  onDragEnd: (info: { offset: { x: number }; velocity: { x: number } }) => void;
  // V2 optional props (Plan 012). When provided, ReplyHeroCard can operate
  // in standalone mode without the legacy QuickModeScreen copy handlers.
  style?: string;
  options?: SuggestionOption[];
  selectedIndex?: number;
  onCopyAll?: (text: string) => void;
  onCopySingleBubble?: (bubbleText: string, bubbleIndex: number) => void;
  copiedAll?: boolean;
  /** Hide the internal full-width Copy All bar when the parent card provides its own footer actions. */
  hideCopyAllBar?: boolean;
  /** Rate a single bubble from its action menu. */
  onFeedback?: (rating: "helpful" | "off", bubbleIndex: number) => void;
  feedbackVotes?: Record<string, "helpful" | "off">;
  /** Toggle a bubble into the picked-lines tray. */
  onTogglePick?: (bubbleIndex: number, text: string) => void;
  pickedKeys?: Record<string, unknown>;
  /** Quote an individual reply bubble into Chat so user can ask Kai to tweak it conversationally. */
  onQuoteBubble?: (bubbleText: string, bubbleIndex: number) => void;
  /** Preload a refinement reference for a single reply bubble. */
  onRefine?: (bubbleText: string, bubbleIndex: number) => void;
  /** Keep a visible copy icon on each bubble even when line actions exist. */
  showCopyIcon?: boolean;
  /** Omit the default top margin when nested under an existing card header. */
  noTopMargin?: boolean;
  /** Copy for the empty-option state when the parent knows why nothing came back. */
  emptyMessage?: string;
}

export function ReplyHeroCard({
  selectedOption,
  optionCount,
  activeTone,
  cursor,
  copiedKey,
  prefersReducedMotion,
  onCopy,
  onSelectVariation,
  onDragEnd,
  options,
  selectedIndex,
  onCopyAll,
  onCopySingleBubble,
  copiedAll,
  hideCopyAllBar,
  onFeedback,
  feedbackVotes,
  onTogglePick,
  pickedKeys,
  onQuoteBubble,
  onRefine,
  showCopyIcon,
  noTopMargin,
  emptyMessage,
}: ReplyHeroCardProps) {
  const [menu, setMenu] = useState<{ index: number; left: number; top: number } | null>(null);
  const [editingBubble, setEditingBubble] = useState<{ index: number; draft: string } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const hasLineActions = Boolean(onFeedback || onTogglePick || onQuoteBubble || onRefine);

  useEffect(() => { setMenu(null); setEditingBubble(null); }, [activeTone, cursor]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") { setMenu(null); triggerRef.current?.focus({ preventScroll: true }); }
    };
    const close = () => setMenu(null);
    const scroll = (event: Event) => { if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) setMenu(null); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", scroll, { capture: true, passive: true });
    window.addEventListener("touchmove", scroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", scroll, true);
      window.removeEventListener("touchmove", scroll, true);
    };
  }, [menu]);

  const closeMenu = (restoreFocus = true) => {
    setMenu(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const openMenu = (index: number, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menu?.index === index) { setMenu(null); return; }
    triggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    const height = 84 + (onQuoteBubble ? 34 : 0) + (onRefine ? 34 : 0) + (onTogglePick ? 34 : 0) + (onFeedback ? 76 : 0);
    setMenu({ index, left: Math.max(8, Math.min(rect.right - 184, window.innerWidth - 192)),
      top: Math.max(8, rect.bottom + height + 8 <= window.innerHeight ? rect.bottom + 4 : rect.top - height - 4) });
  };

  const effectiveOption = selectedOption ?? (options && typeof selectedIndex === 'number' ? options[selectedIndex] : null);
  const effectiveCount = options ? options.length : optionCount;
  const normalizedCursor = effectiveCount > 0 ? cursor % effectiveCount : 0;

  const bubbles = (() => {
    if (!effectiveOption) return [];
    if (Array.isArray((effectiveOption as any).bubbles) && (effectiveOption as any).bubbles.length > 0) {
      return (effectiveOption as any).bubbles as Array<{ replyTo: string | null; text: string }>;
    }
    if (Array.isArray(effectiveOption.replies) && effectiveOption.replies.length > 0) {
      return effectiveOption.replies.map((r) => ({ replyTo: r.originalMessage ?? null, text: r.reply }));
    }
    if (typeof (effectiveOption as any).text === 'string' && (effectiveOption as any).text.trim()) {
      return [{ replyTo: null, text: (effectiveOption as any).text.trim() }];
    }
    return [];
  })();

  const fullText = (() => {
    if (!effectiveOption) return '';
    if (typeof (effectiveOption as any).text === 'string' && (effectiveOption as any).text.trim()) {
      return (effectiveOption as any).text as string;
    }
    return bubbles.map((b) => b.text).join('\n');
  })();

  const handleBubbleCopy = (text: string, idx: number) => {
    if (onCopySingleBubble) {
      onCopySingleBubble(text, idx);
      return;
    }
    onCopy(text, `bubble-${activeTone}-${cursor}-${idx}`);
  };

  const handleCopyAll = () => {
    if (onCopyAll) {
      onCopyAll(fullText);
      return;
    }
    onCopy(fullText, `copyall-${activeTone}-${cursor}`);
  };

  const isAllCopied = typeof copiedAll === 'boolean'
    ? copiedAll
    : copiedKey === `copyall-${activeTone}-${cursor}`;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: "easeOut", delay: 0.05 }}
      className={noTopMargin ? undefined : "mt-2"}
    >
      {effectiveOption && (
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <p style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 500, color: "rgba(26,18,8,0.48)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", margin: 0 }}>
            {bubbles.length > 1 ? `${bubbles.length} bubbles · send in order` : "Tap to copy"}
          </p>
          {effectiveCount > 1 && (
            <div
              className="flex items-center shrink-0"
              style={{ padding: 2, backgroundColor: "rgba(26,18,8,0.055)", borderRadius: 8 }}
            >
              <button
                type="button"
                onClick={() => onSelectVariation((cursor - 1 + effectiveCount) % effectiveCount)}
                aria-label="Previous variation"
                className="cursor-pointer flex items-center justify-center rounded-md hover:bg-black/5 active:scale-90 transition-transform focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                style={{ width: 24, height: 24, border: "none", background: "transparent", color: "rgba(26,18,8,0.58)", padding: 0 }}
              >
                <ChevronLeft size={13} />
              </button>
              {effectiveCount > 3 ? (
                <span aria-live="polite" className="px-1.5 text-[11.5px] tabular-nums font-medium text-[#57483c]" style={{ fontFamily: "'JetBrains Mono', monospace" }}>
                  {normalizedCursor + 1}/{effectiveCount}
                </span>
              ) : Array.from({ length: effectiveCount }, (_, i) => {
                const active = normalizedCursor === i;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onSelectVariation(i)}
                    aria-label={`Variation ${i + 1}`}
                    aria-pressed={active}
                    className="cursor-pointer flex items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                    style={{
                      width: 24,
                      height: 24,
                      border: "none",
                      padding: 0,
                      backgroundColor: active ? "#1A1208" : "transparent",
                      color: active ? "#FFFFFF" : "rgba(26,18,8,0.55)",
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {i + 1}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => onSelectVariation((cursor + 1) % effectiveCount)}
                aria-label="Next variation"
                className="cursor-pointer flex items-center justify-center rounded-md hover:bg-black/5 active:scale-90 transition-transform focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                style={{ width: 24, height: 24, border: "none", background: "transparent", color: "rgba(26,18,8,0.58)", padding: 0 }}
              >
                <ChevronRight size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      <motion.div
        key={`${activeTone}-${cursor}`}
        initial={prefersReducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: prefersReducedMotion ? 0 : 0.14 }}
        drag={!prefersReducedMotion && effectiveCount > 1 ? "x" : false}
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.12}
        whileDrag={{ scale: 0.99, opacity: 0.92 }}
        onDragEnd={(_e, info) => onDragEnd(info)}
      >
        {effectiveOption ? (
          <>
            <div className="space-y-1.5">
              {bubbles.map((bubble, idx) => {
                const replyKey = `bubble-${activeTone}-${cursor}-${idx}`;
                const isCopied = copiedKey === replyKey || (bubbles.length === 1 && isAllCopied);
                const voteKey = `fb-${activeTone}-${cursor}-${idx}`;
                const vote = feedbackVotes?.[voteKey];
                const isPicked = Boolean(pickedKeys?.[`pick-${activeTone}-${cursor}-${idx}`]);
                const isEditingThis = editingBubble?.index === idx;
                return (
                  <div key={idx}>
                    {bubble.replyTo && (
                      <div className="flex items-center gap-1 text-xs mb-1 truncate" style={{ color: "rgba(26,18,8,0.45)" }}>
                        <CornerDownRight size={11} strokeWidth={2} color="rgba(200,82,42,0.55)" />
                        <span className="truncate italic" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5 }}>&quot;{bubble.replyTo}&quot;</span>
                      </div>
                    )}
                    {isEditingThis ? (
                      <div className="rounded-[12px] p-2 bg-[#FBF6EF]" style={{ boxShadow: "0 0 0 1px rgba(168,64,28,0.28)" }}>
                        <textarea
                          autoFocus
                          rows={2}
                          value={editingBubble.draft}
                          onChange={(e) => setEditingBubble({ index: idx, draft: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") { e.preventDefault(); setEditingBubble(null); }
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              const trimmed = editingBubble.draft.trim();
                              if (trimmed) {
                                handleBubbleCopy(trimmed, idx);
                                setEditingBubble(null);
                              }
                            }
                          }}
                          aria-label="Edit reply before copying"
                          className="w-full resize-none rounded-lg bg-white px-2.5 py-1.5 text-[14.5px] leading-[1.4] text-[#1A1208] outline-none"
                          style={{ fontFamily: "'DM Sans', sans-serif", boxShadow: "0 0 0 1px rgba(26,18,8,0.12)" }}
                        />
                        <div className="flex items-center justify-end gap-1.5 mt-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingBubble(null)}
                            className="cursor-pointer px-2.5 rounded-md text-[12px] font-medium text-[#6B5E52] hover:bg-black/5"
                            style={{ height: 28, border: "none", background: "transparent" }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!editingBubble.draft.trim()}
                            onClick={() => {
                              const trimmed = editingBubble.draft.trim();
                              if (!trimmed) return;
                              handleBubbleCopy(trimmed, idx);
                              setEditingBubble(null);
                            }}
                            className="cursor-pointer inline-flex items-center gap-1 px-2.5 rounded-md text-[12px] font-semibold text-white disabled:opacity-40"
                            style={{ height: 28, border: "none", backgroundColor: "#A8401C" }}
                          >
                            <Copy size={12} /> Copy edited
                          </button>
                        </div>
                      </div>
                    ) : (
                    <div className="reply-line">
                      <div className="reply-line-shell" data-copied={isCopied} data-voted={vote || undefined}>
                        <button
                          type="button"
                          onClick={() => (bubbles.length > 1 ? handleBubbleCopy(bubble.text, idx) : handleCopyAll())}
                          className="reply-line-copy"
                          aria-label={bubbles.length > 1 ? `Copy bubble ${idx + 1}` : "Copy this reply"}
                          title={isCopied ? "Copied" : "Copy reply"}
                        >
                          <span className="reply-line-text">{bubble.text}</span>
                          {(isCopied || !hasLineActions || showCopyIcon) && <span className="reply-line-copy-icon" aria-hidden="true">
                            {isCopied ? <Check size={15} strokeWidth={2.5} /> : <Copy size={14} strokeWidth={1.8} />}
                          </span>}
                        </button>
                        {vote && (
                          <span
                            role="img"
                            aria-label={vote === "helpful" ? "Marked helpful" : "Marked off"}
                            title={vote === "helpful" ? "Marked helpful" : "Marked off"}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              alignSelf: "center",
                              paddingLeft: 2,
                              color: vote === "helpful" ? "#48634C" : "#9C4A30",
                            }}
                          >
                            {vote === "helpful" ? <ThumbsUp size={12} strokeWidth={2.2} /> : <ThumbsDown size={12} strokeWidth={2.2} />}
                          </span>
                        )}
                        <button
                          type="button"
                          className="reply-line-more"
                          aria-label={`Actions for reply line ${idx + 1}${vote ? (vote === "helpful" ? " (marked helpful)" : " (marked off)") : ""}`}
                          aria-haspopup="menu"
                          aria-expanded={menu?.index === idx}
                          aria-controls={menu?.index === idx ? menuId : undefined}
                          onClick={(event) => openMenu(idx, event)}
                        ><MoreHorizontal size={16} strokeWidth={1.8} /></button>
                      </div>
                      {menu?.index === idx && createPortal(
                        <div ref={menuRef} id={menuId} className="reply-line-menu" role="menu"
                          aria-label={`Actions for reply line ${idx + 1}`}
                          style={{ left: menu.left, top: menu.top }}
                          onKeyDown={(event) => {
                            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                            event.preventDefault();
                            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                            const current = items.indexOf(document.activeElement as HTMLButtonElement);
                            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                            items[next]?.focus();
                          }}>
                          <button type="button" role="menuitem" onClick={() => { closeMenu(); bubbles.length > 1 ? handleBubbleCopy(bubble.text, idx) : handleCopyAll(); }}>
                            <Copy size={14} /> <span>Copy</span>
                          </button>
                          <button type="button" role="menuitem" onClick={() => { closeMenu(false); setEditingBubble({ index: idx, draft: bubble.text }); }}>
                            <Pencil size={14} /> <span>Edit &amp; copy</span>
                          </button>
                          {onQuoteBubble && <button type="button" role="menuitem" onClick={() => { closeMenu(); onQuoteBubble(bubble.text, idx); }}>
                            <Reply size={14} /> <span>Reply to this</span>
                          </button>}
                          {onRefine && <button type="button" role="menuitem" onClick={() => { closeMenu(); onRefine(bubble.text, idx); }}>
                            <Pencil size={14} /> <span>Refine with Kai</span>
                          </button>}
                          {onTogglePick && <button type="button" role="menuitemcheckbox" aria-checked={isPicked} onClick={() => { closeMenu(); onTogglePick(idx, bubble.text); }}>
                            {isPicked ? <Check size={14} /> : <Plus size={14} />} <span>{isPicked ? "Remove from picked" : "Pick line"}</span>
                          </button>}
                          {onFeedback && <div className="reply-line-menu-feedback">
                            <button type="button" role="menuitemcheckbox" aria-checked={vote === "helpful"} onClick={() => { closeMenu(); onFeedback("helpful", idx); }}>
                              <ThumbsUp size={14} /> <span>Helpful</span>
                            </button>
                            <button type="button" role="menuitemcheckbox" aria-checked={vote === "off"} onClick={() => { closeMenu(); onFeedback("off", idx); }}>
                              <ThumbsDown size={14} /> <span>Off</span>
                            </button>
                          </div>}
                        </div>, document.body
                      )}
                    </div>
                    )}
                  </div>
                );
              })}

              {effectiveOption.conversationHook && (
                <div className="mt-2">
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, fontWeight: 600, letterSpacing: "0.12em", color: "#C8522A", textTransform: "uppercase", marginBottom: 5 }}>
                    keep it going
                  </p>
                  <button
                    onClick={() => onCopy(effectiveOption.conversationHook!, `hook-${activeTone}-${cursor}`)}
                    className="w-full text-left cursor-pointer fade-press"
                    style={{ backgroundColor: "#FFFFFF", border: "1px solid #E8E0D4", borderRadius: 12, padding: "10px 14px" }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", lineHeight: 1.5, flex: 1 }}>
                        {effectiveOption.conversationHook}
                      </p>
                      <span style={{ flexShrink: 0, color: copiedKey === `hook-${activeTone}-${cursor}` ? "#58745A" : "rgba(200,82,42,0.55)" }}>
                        {copiedKey === `hook-${activeTone}-${cursor}` ? <Check size={15} strokeWidth={2.5} /> : <Copy size={13} strokeWidth={2} />}
                      </span>
                    </div>
                  </button>
                </div>
              )}

              {bubbles.length > 1 && !hideCopyAllBar && (
                <button
                  onClick={handleCopyAll}
                  className="w-full cursor-pointer transition-colors active:scale-[0.99]"
                  style={{ marginTop: 6, height: 34, borderRadius: 9, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", backgroundColor: "#FFFFFF", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208" }}
                >
                  {isAllCopied ? "Copied all bubbles" : "Copy all bubbles"}
                </button>
              )}

            </div>

            {(effectiveOption as any).subtext && (effectiveOption as any).subtext !== 'Fallback suggestion.' && (
              <p className="mt-3 text-xs italic" style={{ fontFamily: "'DM Sans', sans-serif", color: "rgba(26,18,8,0.5)" }}>
                {(effectiveOption as any).subtext}
              </p>
            )}
          </>
        ) : (
          <div className="py-6 flex flex-col items-center justify-center text-center" style={{ backgroundColor: "rgba(26,18,8,0.04)", borderRadius: 12 }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.5)" }}>
              {emptyMessage || `No ${activeTone} replies for this message.`}
            </p>
          </div>
        )}
      </motion.div>

      {effectiveCount > 1 && (
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          Variation {normalizedCursor + 1} of {effectiveCount}
        </span>
      )}
    </motion.div>
  );
}
