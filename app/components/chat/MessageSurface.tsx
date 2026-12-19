import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Reply } from "lucide-react";
import { haptics } from "../../utils/haptics";

export function SwipeReplyWrap({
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

export interface MessageAction {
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
export function MessageSurface({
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
