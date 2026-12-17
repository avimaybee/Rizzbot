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
          ? "2px calc(16px + env(safe-area-inset-right)) calc(3px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))"
          : "3px calc(16px + env(safe-area-inset-right)) calc(3px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))",
        backgroundColor: "#F5EFE6",
        borderTop: embedded ? "none" : "1px solid rgba(26, 18, 8, 0.08)",
      }}
    >
      <div
        className="flex items-center max-w-[440px] mx-auto"
        style={{
          backgroundColor: "#EAE2D5",
          borderRadius: 12,
          padding: 3,
          gap: 3,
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
                haptics.light();
                navigate(tab.path);
              }}
              aria-current={isActive ? "page" : undefined}
              className="relative flex-1 flex items-center justify-center gap-1.5 cursor-pointer transition-colors active:scale-[0.98]"
              style={{
                height: 44,
                borderRadius: 9,
                border: "none",
                backgroundColor: "transparent",
                color: isActive ? "#FFFFFF" : "rgba(26, 18, 8, 0.68)",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 600,
                letterSpacing: "-0.01em",
              }}
            >
              {isActive && (
                <motion.span
                  layoutId={embedded ? "tabbar-pill-embedded" : "tabbar-pill-global"}
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: 0,
                    borderRadius: 9,
                    backgroundColor: "#1A1208",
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
