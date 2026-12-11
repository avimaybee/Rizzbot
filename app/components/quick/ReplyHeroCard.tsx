import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronLeft, ChevronRight, Copy, CornerDownRight, Plus, Reply, MoreHorizontal, ThumbsDown, ThumbsUp } from "lucide-react";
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
}: ReplyHeroCardProps) {
  const [menu, setMenu] = useState<{ index: number; left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const hasLineActions = Boolean(onFeedback || onTogglePick || onQuoteBubble);

  useEffect(() => { setMenu(null); }, [activeTone, cursor]);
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

  const openMenu = (index: number, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menu?.index === index) { setMenu(null); return; }
    triggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    const height = 52 + (onQuoteBubble ? 40 : 0) + (onTogglePick ? 40 : 0) + (onFeedback ? 89 : 0);
    setMenu({ index, left: Math.max(8, Math.min(rect.right - 196, window.innerWidth - 204)),
      top: Math.max(8, rect.bottom + height + 8 <= window.innerHeight ? rect.bottom + 6 : rect.top - height - 6) });
  };

  const effectiveOption = selectedOption ?? (options && typeof selectedIndex === 'number' ? options[selectedIndex] : null);
  const effectiveCount = options ? options.length : optionCount;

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
      className="mt-3"
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={`${activeTone}-${cursor}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          drag={!prefersReducedMotion && effectiveCount > 1 ? "x" : false}
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.12}
          whileDrag={{ scale: 0.99, opacity: 0.92 }}
          onDragEnd={(_e, info) => onDragEnd(info)}
          aria-live="polite"
        >
          {effectiveOption ? (
            <>
              <div className="flex items-center justify-between gap-3 mb-2.5">
                <p style={{ flex: 1, fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {bubbles.length > 1 ? `${bubbles.length} bubbles — send in order` : "Your reply"}
                </p>
                {effectiveCount > 1 && (
                  <div className="flex items-center shrink-0" style={{ gap: 2, padding: 2, backgroundColor: "rgba(26,18,8,0.06)", borderRadius: 10 }}>
                    <button
                      type="button"
                      onClick={() => onSelectVariation((cursor - 1 + effectiveCount) % effectiveCount)}
                      aria-label="Previous variation"
                      className="cursor-pointer flex items-center justify-center rounded-lg hover:bg-black/5"
                      style={{ width: 28, height: 32, border: "none", background: "transparent", color: "rgba(26,18,8,0.55)" }}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    {Array.from({ length: effectiveCount }, (_, i) => (
                      <button
                        key={i}
                        onClick={() => onSelectVariation(i)}
                        aria-label={`Variation ${i + 1}`}
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 8,
                          backgroundColor: cursor % effectiveCount === i ? "#1A1208" : "transparent",
                          color: cursor % effectiveCount === i ? "#FFFFFF" : "rgba(26,18,8,0.55)",
                          border: "none",
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 12,
                          fontWeight: 500,
                          cursor: "pointer",
                        }}
                      >
                        {i + 1}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => onSelectVariation((cursor + 1) % effectiveCount)}
                      aria-label="Next variation"
                      className="cursor-pointer flex items-center justify-center rounded-lg hover:bg-black/5"
                      style={{ width: 28, height: 32, border: "none", background: "transparent", color: "rgba(26,18,8,0.55)" }}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-2.5">
                {bubbles.map((bubble, idx) => {
                  const replyKey = `bubble-${activeTone}-${cursor}-${idx}`;
                  const isCopied = copiedKey === replyKey || (bubbles.length === 1 && isAllCopied);
                  const voteKey = `fb-${activeTone}-${cursor}-${idx}`;
                  const vote = feedbackVotes?.[voteKey];
                  const isPicked = Boolean(pickedKeys?.[`pick-${activeTone}-${cursor}-${idx}`]);
                  return (
                    <div key={idx}>
                      {bubble.replyTo && (
                        <div className="flex items-center gap-1.5 text-xs mb-1.5 truncate" style={{ color: "rgba(26,18,8,0.45)" }}>
                          <CornerDownRight size={12} strokeWidth={2} color="rgba(200,82,42,0.55)" />
                          <span className="truncate italic" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12 }}>&quot;{bubble.replyTo}&quot;</span>
                        </div>
                      )}
                      <div className="reply-line">
                        <div className="reply-line-shell" data-copied={isCopied}>
                          <button
                            type="button"
                            onClick={() => (bubbles.length > 1 ? handleBubbleCopy(bubble.text, idx) : handleCopyAll())}
                            className="reply-line-copy"
                            aria-label={bubbles.length > 1 ? `Copy bubble ${idx + 1}` : "Copy this reply"}
                            title={isCopied ? "Copied" : "Copy reply"}
                          >
                            <span className="reply-line-text">{bubble.text}</span>
                            {(isCopied || !hasLineActions) && <span className="reply-line-copy-icon" aria-hidden="true">
                              {isCopied ? <Check size={16} strokeWidth={2.5} /> : <Copy size={15} strokeWidth={1.8} />}
                            </span>}
                          </button>
                          {hasLineActions && <button
                            type="button"
                            className="reply-line-more"
                            aria-label={`Actions for reply line ${idx + 1}`}
                            aria-haspopup="menu"
                            aria-expanded={menu?.index === idx}
                            aria-controls={menu?.index === idx ? menuId : undefined}
                            onClick={(event) => openMenu(idx, event)}
                          ><MoreHorizontal size={17} strokeWidth={1.8} /></button>}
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
                            <button type="button" role="menuitem" onClick={() => { setMenu(null); bubbles.length > 1 ? handleBubbleCopy(bubble.text, idx) : handleCopyAll(); }}>
                              <Copy size={15} /> <span>Copy</span>
                            </button>
                            {onQuoteBubble && <button type="button" role="menuitem" onClick={() => { setMenu(null); onQuoteBubble(bubble.text, idx); }}>
                              <Reply size={15} /> <span>Reply to Kai</span>
                            </button>}
                            {onTogglePick && <button type="button" role="menuitemcheckbox" aria-checked={isPicked} onClick={() => { setMenu(null); onTogglePick(idx, bubble.text); }}>
                              {isPicked ? <Check size={15} /> : <Plus size={15} />} <span>{isPicked ? "Remove from picked" : "Pick line"}</span>
                            </button>}
                            {onFeedback && <div className="reply-line-menu-feedback">
                              <button type="button" role="menuitemcheckbox" aria-checked={vote === "helpful"} onClick={() => { setMenu(null); onFeedback("helpful", idx); }}>
                                <ThumbsUp size={15} /> <span>Helpful</span>
                              </button>
                              <button type="button" role="menuitemcheckbox" aria-checked={vote === "off"} onClick={() => { setMenu(null); onFeedback("off", idx); }}>
                                <ThumbsDown size={15} /> <span>Off</span>
                              </button>
                            </div>}
                          </div>, document.body
                        )}
                      </div>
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
                    className="w-full cursor-pointer"
                    style={{ marginTop: 8, height: 40, borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#FFFFFF", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}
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
                No {activeTone} replies for this one — try another style.
              </p>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </motion.div>
  );
}
