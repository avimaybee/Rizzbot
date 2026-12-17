import { useEffect, useRef } from "react";
import { RouterProvider } from "react-router";
import { MotionConfig } from "motion/react";
import { router } from "./routes";
import { ToastProvider } from "./components/ui/Toast";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AppProvider, useAppContext } from "./app-context";

const WELLBEING_TITLE_ID = "wellbeing-modal-title";

function WellbeingDialog({
  title,
  message,
  onDismiss,
  onDismissForDay,
}: {
  title: string;
  message: string;
  onDismiss: () => void;
  onDismissForDay: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    primaryButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousFocus && document.contains(previousFocus)) {
        previousFocus.focus();
      }
    };
  }, [onDismiss]);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto px-5"
      style={{
        backgroundColor: "rgba(26,18,8,0.45)",
        paddingTop: "calc(20px + env(safe-area-inset-top))",
        paddingRight: "calc(20px + env(safe-area-inset-right))",
        paddingBottom: "calc(20px + env(safe-area-inset-bottom))",
        paddingLeft: "calc(20px + env(safe-area-inset-left))",
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={WELLBEING_TITLE_ID}
        tabIndex={-1}
        className="w-full max-w-[390px]"
        style={{
          backgroundColor: "#FDFAF5",
          borderRadius: 24,
          padding: 24,
          boxShadow: "0 20px 60px rgba(26,18,8,0.2)",
          maxHeight: "calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 40px)",
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
        }}
      >
        <p
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 11,
            letterSpacing: "0.15em",
            textTransform: "uppercase",
            color: "rgba(26,18,8,0.48)",
          }}
        >
          Wellbeing
        </p>
        <p
          id={WELLBEING_TITLE_ID}
          style={{
            marginTop: 8,
            fontFamily: "'Cormorant Garamond', serif",
            fontSize: 30,
            fontStyle: "italic",
            color: "#1A1208",
            lineHeight: 1.15,
          }}
        >
          {title}
        </p>
        <p
          style={{
            marginTop: 12,
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 14,
            color: "rgba(26,18,8,0.62)",
            lineHeight: 1.6,
          }}
        >
          {message}
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <button
            ref={primaryButtonRef}
            type="button"
            onClick={onDismiss}
            style={{
              height: 48,
              borderRadius: 999,
              border: "none",
              backgroundColor: "#A8401C",
              color: "#FFFFFF",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
              boxShadow: "0 4px 14px rgba(168, 64, 28, 0.2)",
            }}
          >
            I am good, continue
          </button>
          <button
            type="button"
            onClick={onDismissForDay}
            style={{
              height: 48,
              borderRadius: 999,
              border: "1px solid #E8E0D4",
              backgroundColor: "transparent",
              color: "rgba(26,18,8,0.7)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            Skip reminders today
          </button>
        </div>
      </div>
    </div>
  );
}

function WellbeingModal() {
  const { wellbeingCheckIn, dismissWellbeing, dismissWellbeingForDay } = useAppContext();

  if (!wellbeingCheckIn?.triggered || !wellbeingCheckIn.reason) return null;

  const content = {
    late_night: {
      title: "Late-night check-in",
      message:
        "It is late and things can feel more intense at night. Pause for a minute, then decide your next move with a clear head.",
    },
    same_person: {
      title: "Energy balance check",
      message:
        "You have spent a lot of energy on one person. Make sure they are matching your effort before you keep investing.",
    },
    high_frequency: {
      title: "Take a quick breather",
      message:
        "You have run many sessions recently. A short break can help you return with better judgment.",
    },
    high_risk: {
      title: "Pattern risk detected",
      message:
        "Recent conversations look high-risk. Protect your peace first and only respond when it serves you.",
    },
  }[wellbeingCheckIn.reason];

  return (
    <WellbeingDialog
      title={content.title}
      message={content.message}
      onDismiss={dismissWellbeing}
      onDismissForDay={dismissWellbeingForDay}
    />
  );
}

function AppRouter() {
  const { authLoading, authUser } = useAppContext();

  if (authLoading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ backgroundColor: "#F5EFE6" }}
      >
        <div className="text-center" role="status" aria-live="polite">
          <div
            className="animate-spin"
            aria-hidden="true"
            style={{
              width: 34,
              height: 34,
              borderRadius: "50%",
              border: "2px solid #E8E0D4",
              borderTopColor: "#C8522A",
              margin: "0 auto",
            }}
          />
          <p
            style={{
              marginTop: 10,
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              color: "rgba(26,18,8,0.7)",
            }}
          >
            getting things ready…
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <ErrorBoundary label="router" signedIn={Boolean(authUser)}>
        <RouterProvider key={authUser?.uid || "signed-out"} router={router} />
      </ErrorBoundary>
      <WellbeingModal />
    </div>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AppProvider>
        <ToastProvider>
          <AppRouter />
        </ToastProvider>
      </AppProvider>
    </MotionConfig>
  );
}
