import { useEffect, useId, useRef, type CSSProperties, type RefObject } from "react";
import { motion } from "motion/react";
import { Info } from "lucide-react";

export type Tone = "Real" | "Smooth" | "Playful" | "Bold" | "Your Style";

interface ToneRailProps {
  toneOptions: readonly { key: Tone; help: string | null }[];
  toneHasOptions: (key: Tone) => boolean;
  activeTone: Tone;
  onSelectTone: (key: Tone) => void;
  showStyleTooltip: string | null;
  onToggleStyleTooltip: (key: Tone) => void;
  scrollFade: { ref: RefObject<HTMLDivElement | null>; style: CSSProperties };
  onCloseStyleTooltip?: () => void;
}

function unavailableReason(key: Tone): string {
  return key === "Your Style"
    ? "Your Style needs voice samples."
    : `No ${key} lines for this message.`;
}

export function ToneRail({
  toneOptions,
  toneHasOptions,
  activeTone,
  onSelectTone,
  showStyleTooltip,
  onToggleStyleTooltip,
  scrollFade,
  onCloseStyleTooltip,
}: ToneRailProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tooltipId = useId();
  const noteId = useId();

  const openTip = showStyleTooltip ? toneOptions.find((t) => t.key === showStyleTooltip) || null : null;
  const closeTip = () => {
    if (!showStyleTooltip) return;
    if (onCloseStyleTooltip) onCloseStyleTooltip();
    else onToggleStyleTooltip(showStyleTooltip as Tone);
  };

  useEffect(() => {
    if (!showStyleTooltip) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeTip();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeTip();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showStyleTooltip, onCloseStyleTooltip, onToggleStyleTooltip]);

  const unavailableTones = toneOptions.filter(({ key }) => !toneHasOptions(key)).map(({ key }) => key);
  const styleUnavailable = unavailableTones.includes("Your Style");
  const otherUnavailable = unavailableTones.some((key) => key !== "Your Style");
  const unavailableNote = [
    styleUnavailable ? "Your Style needs voice samples" : null,
    otherUnavailable ? "Greyed styles have no lines for this message" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: "easeOut", delay: 0.05 }}
      >
        <div
          ref={scrollFade.ref}
          className="flex gap-2 mt-3 overflow-x-auto pb-1 no-scrollbar"
          style={scrollFade.style}
        >
          {toneOptions.map(({ key, help }) => {
            const available = toneHasOptions(key);
            const isActive = available && activeTone === key;
            const isTipOpen = showStyleTooltip === key;
            return (
              <div
                key={key}
                className="relative shrink-0 flex items-center"
                style={{ height: 44, opacity: available ? 1 : 0.4, transition: "opacity 0.2s ease" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!available) return;
                    if (showStyleTooltip) closeTip();
                    onSelectTone(key);
                  }}
                  disabled={!available}
                  aria-disabled={!available || undefined}
                  aria-pressed={isActive}
                  title={!available ? unavailableReason(key) : undefined}
                  aria-describedby={!available && unavailableNote ? noteId : undefined}
                  className={`flex items-center gap-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C] ${
                    available ? "cursor-pointer" : "cursor-not-allowed"
                  }`}
                  style={{
                    height: 40,
                    borderRadius: 100,
                    padding: help ? "0 44px 0 16px" : "0 16px",
                    backgroundColor: isActive ? "#1A1208" : "transparent",
                    color: isActive ? "#FFFFFF" : "rgba(26, 18, 8, 0.55)",
                    border: isActive ? "1px solid #1A1208" : "1px solid #E8E0D4",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                  }}
                >
                  {key}
                </button>
                {help && (
                  <button
                    type="button"
                    aria-label={`About ${key}`}
                    aria-expanded={isTipOpen}
                    aria-controls={tooltipId}
                    onClick={() => onToggleStyleTooltip(key)}
                    className="cursor-pointer absolute right-0 top-0 flex items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                    style={{ width: 44, height: 44, border: "none", background: "transparent", padding: 0 }}
                  >
                    <Info size={12} strokeWidth={2} color={isActive ? "rgba(255,255,255,0.6)" : "rgba(26,18,8,0.35)"} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </motion.div>

      {unavailableNote && (
        <p
          id={noteId}
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 11.5,
            color: "rgba(26,18,8,0.5)",
            marginTop: 2,
            lineHeight: 1.35,
          }}
        >
          {unavailableNote}
        </p>
      )}

      <div
        id={tooltipId}
        role="tooltip"
        hidden={!openTip}
        style={{
          position: "absolute",
          left: 0,
          top: "100%",
          marginTop: 4,
          zIndex: 30,
          backgroundColor: "#1A1208",
          borderRadius: 10,
          padding: "8px 12px",
          width: 230,
          maxWidth: "calc(100vw - 48px)",
          boxShadow: "0 6px 20px rgba(26,18,8,0.18)",
        }}
      >
        {openTip && (
          <>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#FDFAF5", lineHeight: 1.4, margin: 0 }}>
              {openTip.help}
            </p>
            {!toneHasOptions(openTip.key) && (
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11.5,
                  color: "rgba(253,250,245,0.72)",
                  lineHeight: 1.4,
                  marginTop: 4,
                  marginBottom: 0,
                }}
              >
                {unavailableReason(openTip.key)}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
