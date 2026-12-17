import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import { X, Check, AlertCircle, Info } from "lucide-react";
import { haptics } from "../../utils/haptics";

type ToastType = "success" | "error" | "info";

interface Toast {
  id: string;
  message: string;
  type: ToastType;
}

interface ToastContextType {
  toast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);
let toastCounter = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((message: string, type: ToastType = "info") => {
    const id = `toast-${++toastCounter}`;
    setToasts((prev) => [...prev, { id, message, type }]);

    // Haptic feedback for toast (respects the rizzbot_haptics preference)
    if (type === "error") haptics.error();
    else if (type === "success") haptics.success();
    else haptics.light();
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        className="fixed left-1/2 transform -translate-x-1/2 z-[300] flex flex-col gap-2 w-full max-w-sm px-4 pointer-events-none"
        style={{ top: "calc(64px + env(safe-area-inset-top))" }}
      >
        {toasts.map((t) => (
          <ToastItem key={t.id} {...t} onDismiss={removeToast} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({
  id,
  message,
  type,
  onDismiss,
}: Toast & { onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false);
  const duration = type === "error" ? 6500 : message.length > 80 ? 4500 : 3000;

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => onDismiss(id), duration);
    return () => clearTimeout(timer);
  }, [id, onDismiss, duration, paused]);

  const icons = {
    success: <Check size={17} strokeWidth={2.4} className="text-[#48634c]" />,
    error: <AlertCircle size={17} strokeWidth={2.2} className="text-[#A8401C]" />,
    info: <Info size={17} strokeWidth={2.2} className="text-[#C8522A]" />,
  };

  const iconBg = {
    success: "bg-[#7A9E7E]/15",
    error: "bg-[#FDF0F0]",
    info: "bg-[#F5E8E0]",
  };

  const borderColor = {
    success: "#D3DED3",
    error: "#EBC9BE",
    info: "#E8E0D4",
  };

  // The stack container is pointer-events-none so empty space stays click-through;
  // each card opts back in to receive hover/tap and keep its timer paused on hover.
  return (
    <div
      role={type === "error" ? "alert" : "status"}
      aria-live={type === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") setPaused(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") setPaused(false);
      }}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto animate-in fade-in slide-in-from-top-2 flex items-center gap-3 rounded-2xl py-3 pl-3.5 pr-1.5"
      style={{
        backgroundColor: "#FDFAF5",
        border: `1px solid ${borderColor[type]}`,
        boxShadow: "0 10px 28px rgba(26, 18, 8, 0.12), 0 2px 6px rgba(26, 18, 8, 0.06)",
        color: "#1A1208",
        fontFamily: "'DM Sans', sans-serif",
      }}
    >
      <div className={`shrink-0 w-8 h-8 rounded-full ${iconBg[type]} flex items-center justify-center`}>
        {icons[type]}
      </div>
      <p className="flex-1 text-sm font-medium leading-snug">{message}</p>
      <button
        type="button"
        onClick={() => onDismiss(id)}
        aria-label="Dismiss notification"
        className="shrink-0 flex h-11 w-11 items-center justify-center rounded-xl text-[#1A1208]/65 transition-colors hover:bg-[#F5EFE6] hover:text-[#1A1208] active:bg-[#EDE5D8]"
      >
        <X size={16} strokeWidth={2.2} />
      </button>
    </div>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
}
