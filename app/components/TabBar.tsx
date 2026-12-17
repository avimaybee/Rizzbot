import { MessageSquare, Zap } from "lucide-react";
import { motion } from "motion/react";
import { useLocation, useNavigate } from "react-router";
import { haptics } from "../utils/haptics";

const tabs = [
  { label: "Chat", icon: MessageSquare, path: "/chat" },
  { label: "Quick", icon: Zap, path: "/quick" },
];

export function TabBar({ embedded = false }: { embedded?: boolean } = {}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  // When rendered globally, Chat embeds TabBar directly below its composer so it flows cleanly with keyboard/sidebar.
  if (!embedded && pathname.startsWith("/chat")) {
    return null;
  }

  return (
    <nav
      aria-label="Primary"
      className={embedded ? "w-full shrink-0" : "fixed bottom-0 left-0 right-0 z-50"}
      style={{
        padding: embedded
          ? "3px calc(12px + env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom)) calc(12px + env(safe-area-inset-left))"
          : "4px calc(12px + env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom)) calc(12px + env(safe-area-inset-left))",
        backgroundColor: "#F5EFE6",
        boxShadow: embedded ? "inset 0 1px 0 rgba(26, 18, 8, 0.055)" : "inset 0 1px 0 rgba(26, 18, 8, 0.08)",
      }}
    >
      <div
        className="flex items-center max-w-[360px] mx-auto"
        style={{
          backgroundColor: "rgba(26, 18, 8, 0.048)",
          borderRadius: 10,
          padding: 2,
          gap: 2,
        }}
      >
        {tabs.map((tab) => {
          // Chat owns /chat and its nested routes; Quick owns only /quick.
          // Utility routes (settings, history, voice, ...) leave both tabs unselected.
          const isActive =
            tab.path === "/quick"
              ? pathname === "/quick"
              : pathname === tab.path || pathname.startsWith(`${tab.path}/`);
          const Icon = tab.icon;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => {
                if (isActive) return;
                haptics.light();
                navigate(tab.path);
              }}
              aria-current={isActive ? "page" : undefined}
              className="relative flex-1 flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.98]"
              style={{
                height: 32,
                borderRadius: 8,
                border: "none",
                backgroundColor: "transparent",
                color: isActive ? "#9E3B1A" : "rgba(26, 18, 8, 0.58)",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: isActive ? 600 : 500,
                letterSpacing: "-0.01em",
              }}
            >
              {isActive && (
                <motion.span
                  layoutId={embedded ? "tabbar-pill-embedded" : "tabbar-pill-global"}
                  transition={{ type: "spring", stiffness: 560, damping: 40 }}
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: 8,
                    backgroundColor: "#FDFAF5",
                    boxShadow: "0 0 0 1px rgba(26, 18, 8, 0.07), 0 1px 2px rgba(26, 18, 8, 0.06)",
                  }}
                />
              )}
              <span className="relative z-10 flex items-center gap-1.5">
                <Icon size={14} strokeWidth={2.1} />
                <span>{tab.label}</span>
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
