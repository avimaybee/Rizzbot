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
  const duration = type === "error" ? 5000 : message.length > 80 ? 4500 : 3000;

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => onDismiss(id), duration);
    return () => clearTimeout(timer);
  }, [id, onDismiss, duration, paused]);

  const icons = {
    success: <Check size={18} className="text-[#48634c]" />,
    error: <AlertCircle size={18} className="text-[#A8401C]" />,
    info: <Info size={18} className="text-[#C8522A]" />,
  };

  const iconBg = {
    success: "bg-[#7A9E7E]/15",
    error: "bg-[#FDF0F0]",
    info: "bg-[#F5E8E0]",
  };

  return (
    <div
      role={type === "error" ? "alert" : "status"}
      aria-live={type === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="flex items-center gap-3 p-4 rounded-xl shadow-lg animate-in fade-in slide-in-from-top-2 pointer-events-none"
      style={{
        backgroundColor: "#FDFAF5",
        border: "1px solid #E8E0D4",
        color: "#1A1208",
        fontFamily: "'DM Sans', sans-serif",
      }}
    >
      <div className={`shrink-0 w-8 h-8 rounded-full ${iconBg[type]} flex items-center justify-center`}>
        {icons[type]}
      </div>
      <p className="flex-1 text-sm font-medium">{message}</p>
      <button
        type="button"
        onClick={() => onDismiss(id)}
        aria-label="Dismiss notification"
        className="shrink-0 -my-2 -mr-2 flex h-11 w-11 items-center justify-center rounded-lg pointer-events-auto text-[#1A1208]/40 hover:text-[#1A1208]"
      >
        <X size={16} />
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
