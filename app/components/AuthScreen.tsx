import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { GrainOverlay } from "./GrainOverlay";
import { ChevronLeft, Mail } from "lucide-react";
import {
  completeGoogleRedirectSignIn,
  getAuthErrorMessage,
  isInAppBrowser,
  resetPassword,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from "../../services/firebaseService";
import { useAppContext } from "../app-context";

// Must match RETURN_PATH_KEY in app/routes.tsx.
const RETURN_PATH_KEY = "rizzbot_auth_return_to";

const isSafeReturnPath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.startsWith("/auth");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const photos = [
  {
    src: "https://images.unsplash.com/photo-1761046543573-5dd23d38ea85?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&ixid=M3w3Nzg4Nzd8MHwxfHNlYXJjaHwxfHx5b3VuZyUyMHdvbWFuJTIwc21pbGluZyUyMHBvcnRyYWl0JTIwd2FybXxlbnwxfHx8fDE3NzIxODg0MzJ8MA&ixlib=rb-4.1.0&q=80&w=1080",
    rotate: "-6deg",
    top: "15%",
    left: "8%",
    zIndex: 1,
  },
  {
    src: "https://images.unsplash.com/photo-1628499636754-3162d34ca39c?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&ixid=M3w3Nzg4Nzd8MHwxfHNlYXJjaHwxfHx5b3VuZyUyMG1hbiUyMGxhdWdoaW5nJTIwY2FuZGlkJTIwcG9ydHJhaXR8ZW58MXx8fHwxNzcyMTg4NDMyfDA&ixlib=rb-4.1.0&q=80&w=1080",
    rotate: "4deg",
    top: "8%",
    left: "33%",
    zIndex: 2,
  },
  {
    src: "https://images.unsplash.com/photo-1758523672800-63130c59175b?crop=entropy&cs=tinysrgb&fit=max&fm=jpg&ixid=M3w3Nzg4Nzd8MHwxfHNlYXJjaHwxfHxjb3VwbGUlMjBoYXBweSUyMGNhc3VhbCUyMGRhdGluZ3xlbnwxfHx8fDE3NzIxODg0MzN8MA&ixlib=rb-4.1.0&q=80&w=1080",
    rotate: "-3deg",
    top: "16%",
    left: "56%",
    zIndex: 3,
  },
];

type EmailMode = "signin" | "signup" | "reset";
type PendingAction = "google" | "email" | null;

function Polaroid({ photo, onError }: { photo: (typeof photos)[number]; onError: () => void }) {
  return (
    <div
      className="absolute"
      style={{
        top: photo.top,
        left: photo.left,
        transform: `rotate(${photo.rotate})`,
        zIndex: photo.zIndex,
        width: "42%",
      }}
    >
      <div
        className="p-2 pb-6"
        style={{
          backgroundColor: "#FFFFFF",
          borderRadius: 8,
          boxShadow: "0 4px 18px rgba(26, 18, 8, 0.12)",
        }}
      >
        <img
          src={photo.src}
          alt=""
          aria-hidden="true"
          draggable={false}
          onError={onError}
          className="block w-full aspect-[3/4] object-cover"
          style={{ borderRadius: 4 }}
        />
      </div>
    </div>
  );
}

function GoogleGlyph({ monochrome = false }: { monochrome?: boolean }) {
  const blue = monochrome ? "#FFFFFF" : "#4285F4";
  const green = monochrome ? "#FFFFFF" : "#34A853";
  const yellow = monochrome ? "#FFFFFF" : "#FBBC05";
  const red = monochrome ? "#FFFFFF" : "#EA4335";
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z"
        fill={blue}
      />
      <path
        d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.258c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332C2.438 15.983 5.482 18 9 18z"
        fill={green}
      />
      <path
        d="M3.964 10.707c-.18-.54-.282-1.117-.282-1.707s.102-1.167.282-1.707V4.961H.957C.347 6.175 0 7.547 0 9s.348 2.825.957 4.039l3.007-2.332z"
        fill={yellow}
      />
      <path
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0 5.482 0 2.438 2.017.957 4.961L3.964 7.293C4.672 5.163 6.656 3.58 9 3.58z"
        fill={red}
      />
    </svg>
  );
}

function Spinner({ light = false }: { light?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block animate-spin"
      style={{
        width: 16,
        height: 16,
        borderRadius: "50%",
        border: `2px solid ${light ? "rgba(255, 255, 255, 0.35)" : "rgba(26, 18, 8, 0.25)"}`,
        borderTopColor: light ? "#FFFFFF" : "#1A1208",
      }}
    />
  );
}

function AuthFeedback({
  error,
  successMessage,
}: {
  error: string | null;
  successMessage: string | null;
}) {
  if (!error && !successMessage) return null;
  const baseStyle = {
    fontFamily: "'DM Sans', sans-serif",
    fontSize: 13,
    lineHeight: 1.45,
  } as const;
  return (
    <div className="w-full flex flex-col gap-2">
      {error && (
        <p
          role="alert"
          className="w-full text-left rounded-xl px-3 py-2.5"
          style={{
            ...baseStyle,
            color: "#9E2A1A",
            backgroundColor: "#FBECE6",
            border: "1px solid rgba(200, 82, 42, 0.22)",
          }}
        >
          {error}
        </p>
      )}
      {successMessage && (
        <p
          role="status"
          className="w-full text-left rounded-xl px-3 py-2.5"
          style={{
            ...baseStyle,
            color: "#2F6B3A",
            backgroundColor: "#EDF4EE",
            border: "1px solid rgba(47, 107, 58, 0.18)",
          }}
        >
          {successMessage}
        </p>
      )}
    </div>
  );
}

const inputClass =
  "w-full h-[40px] px-3 rounded-[10px] border border-[rgba(26,18,8,0.12)] bg-[#FDFAF5] text-[14.5px] text-[#1A1208] placeholder:text-[rgba(26,18,8,0.38)] outline-none transition-[border-color,box-shadow,background-color] duration-150 focus:border-[#A8401C] focus:bg-white focus:shadow-[0_0_0_3px_rgba(168,64,28,0.12)]";

const pillBaseClass =
  "w-full flex items-center justify-center gap-2 rounded-[11px] cursor-pointer transition-all active:scale-[0.99] disabled:cursor-default disabled:opacity-60";

const pillTextStyle = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  fontWeight: 600,
  border: "none",
} as const;

export function AuthScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { authUser } = useAppContext();
  const inAppBrowser = isInAppBrowser();
  const [mode, setMode] = useState<EmailMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [failedPhotos, setFailedPhotos] = useState<Record<number, boolean>>({});
  const redirectCheckedRef = useRef(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const loading = pendingAction !== null;

  useEffect(() => {
    if (!authUser) return;
    const state = location.state as { from?: unknown; startVoiceQuiz?: unknown } | null;

    let storedFrom: string | null = null;
    try {
      storedFrom = sessionStorage.getItem(RETURN_PATH_KEY);
      sessionStorage.removeItem(RETURN_PATH_KEY);
    } catch {
      // Storage unavailable — rely on router state.
    }

    const from = isSafeReturnPath(state?.from)
      ? state.from
      : isSafeReturnPath(storedFrom)
        ? storedFrom
        : null;

    navigate(state?.startVoiceQuiz ? "/voice" : from || "/chat", { replace: true });
  }, [authUser, navigate, location.state]);

  useEffect(() => {
    if (redirectCheckedRef.current) return;
    redirectCheckedRef.current = true;
    void completeGoogleRedirectSignIn().catch((err: unknown) => {
      setError(getAuthErrorMessage(err));
    });
  }, []);

  useEffect(() => {
    if (!showEmailForm) return;
    const timer = window.setTimeout(() => {
      const input = emailInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [showEmailForm]);

  const clearFeedback = () => {
    setError(null);
    setSuccessMessage(null);
  };

  const handleBack = () => {
    try {
      sessionStorage.removeItem(RETURN_PATH_KEY);
    } catch {
      // Storage unavailable.
    }
    navigate("/");
  };

  const handleGoogle = async () => {
    if (inAppBrowser) {
      // Embedded webviews block Google OAuth; route the user to email instead.
      setShowEmailForm(true);
      return;
    }
    clearFeedback();
    setPendingAction("google");
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setError(getAuthErrorMessage(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleEmailSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    clearFeedback();

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Enter your email address.");
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError("Enter a valid email address.");
      return;
    }
    if (mode !== "reset") {
      if (!password) {
        setError("Enter your password.");
        return;
      }
      if (mode === "signup" && password.length < 6) {
        setError("Password must be at least 6 characters.");
        return;
      }
    }

    setPendingAction("email");
    try {
      if (mode === "signup") {
        await signUpWithEmail(trimmedEmail, password, displayName.trim() || undefined);
      } else if (mode === "signin") {
        await signInWithEmail(trimmedEmail, password);
      } else {
        await resetPassword(trimmedEmail);
        setSuccessMessage("Reset link sent. Check your email.");
      }
    } catch (err: unknown) {
      setError(getAuthErrorMessage(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleModeChange = (nextMode: EmailMode) => {
    setMode(nextMode);
    clearFeedback();
  };

  const handleToggleEmailForm = () => {
    setShowEmailForm((prev) => !prev);
    clearFeedback();
  };

  const handleEmailChange = (value: string) => {
    setEmail(value);
    clearFeedback();
  };

  const handlePasswordChange = (value: string) => {
    setPassword(value);
    clearFeedback();
  };

  const handleDisplayNameChange = (value: string) => {
    setDisplayName(value);
    clearFeedback();
  };

  const emailSubmitLabel =
    pendingAction === "email"
      ? mode === "reset"
        ? "Sending…"
        : mode === "signup"
          ? "Creating account…"
          : "Signing in…"
      : mode === "reset"
        ? "Send reset link"
        : mode === "signup"
          ? "Create account"
          : "Sign in";

  const compact = showEmailForm;
  const allPhotosFailed = photos.every((_, i) => failedPhotos[i]);
  const heroHeight = allPhotosFailed
    ? "calc(56px + env(safe-area-inset-top, 0px))"
    : compact
      ? "16dvh"
      : "32dvh";
  const sheetOverlap = allPhotosFailed ? "0px" : compact ? "-2dvh" : "-5dvh";

  const googleButton = (() => {
    if (inAppBrowser) {
      return (
        <div
          className="w-full rounded-2xl px-3.5 py-3 text-left"
          style={{ backgroundColor: "#F5EFE6", border: "1px solid #E8E0D4" }}
        >
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              lineHeight: 1.5,
              color: "rgba(26, 18, 8, 0.7)",
            }}
          >
            Google sign-in doesn't work inside this app's browser. Open in Safari/Chrome, or use email below.
          </p>
        </div>
      );
    }
    if (compact) {
      return (
        <button
          type="button"
          onClick={handleGoogle}
          disabled={loading}
          className={`${pillBaseClass} bg-white enabled:hover:bg-[#FBF6EE]`}
          style={{ ...pillTextStyle, height: 42, color: "#1A1208", boxShadow: "0 0 0 1px rgba(26,18,8,0.12)" }}
        >
          {pendingAction === "google" ? <Spinner /> : <GoogleGlyph />}
          {pendingAction === "google" ? "Signing in…" : "Continue with Google"}
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={handleGoogle}
        disabled={loading}
        className={`${pillBaseClass} bg-[#A8401C] enabled:hover:bg-[#8E3516]`}
        style={{ ...pillTextStyle, height: 44, color: "#FFFFFF", fontWeight: 600, boxShadow: "0 2px 10px rgba(168,64,28,0.22)" }}
      >
        {pendingAction === "google" ? <Spinner light /> : <GoogleGlyph monochrome />}
        {pendingAction === "google" ? "Signing in…" : "Continue with Google"}
      </button>
    );
  })();

  const emailToggleClosed = inAppBrowser ? (
    <button
      type="button"
      onClick={handleToggleEmailForm}
      disabled={loading}
      className={`${pillBaseClass} bg-[#A8401C] enabled:hover:bg-[#8E3516]`}
      style={{ ...pillTextStyle, height: 44, color: "#FFFFFF", fontWeight: 600 }}
    >
      <Mail size={16} aria-hidden="true" />
      Sign in with Email
    </button>
  ) : (
    <button
      type="button"
      onClick={handleToggleEmailForm}
      disabled={loading}
      className={`${pillBaseClass} bg-white enabled:hover:bg-[#FBF6EE]`}
      style={{ ...pillTextStyle, height: 42, color: "#1A1208", boxShadow: "0 0 0 1px rgba(26,18,8,0.12)" }}
    >
      <Mail size={16} aria-hidden="true" />
      Sign in with Email
    </button>
  );

  return (
    <div
      className="relative flex flex-col"
      style={{ backgroundColor: "#F5EFE6", minHeight: "100dvh" }}
    >
      <GrainOverlay />

      <button
        type="button"
        onClick={handleBack}
        aria-label="Back"
        className="absolute left-4 z-30 flex items-center justify-center cursor-pointer"
        style={{
          top: "max(16px, env(safe-area-inset-top, 0px))",
          width: 40,
          height: 40,
          borderRadius: 100,
          border: "1px solid #E8E0D4",
          backgroundColor: "rgba(253, 250, 245, 0.92)",
          color: "#1A1208",
          boxShadow: "0 2px 10px rgba(26, 18, 8, 0.08)",
        }}
      >
        <ChevronLeft size={20} aria-hidden="true" />
      </button>

      <div
        className="relative w-full shrink-0 overflow-hidden"
        style={{
          height: heroHeight,
          transition: "height 280ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {!allPhotosFailed && (
          <div className="relative w-full h-full max-w-[430px] mx-auto">
            {photos.map((photo, i) =>
              failedPhotos[i] ? null : (
                <Polaroid
                  key={i}
                  photo={photo}
                  onError={() => setFailedPhotos((prev) => ({ ...prev, [i]: true }))}
                />
              )
            )}
          </div>
        )}
      </div>

      <div
        className="relative z-20 flex-1"
        style={{
          backgroundColor: "#FDFAF5",
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          boxShadow: "0 -4px 30px rgba(26, 18, 8, 0.08)",
          marginTop: sheetOverlap,
          transition: "margin-top 280ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        <div
          className="w-full max-w-[430px] mx-auto flex flex-col items-center px-5"
          style={{
            paddingTop: compact ? 18 : 24,
            paddingBottom: "calc(24px + env(safe-area-inset-bottom, 0px))",
          }}
        >
          <img
            src="/logo.png"
            alt="Rizzbot"
            style={{
              width: compact ? 32 : 38,
              height: compact ? 32 : 38,
              borderRadius: 10,
              marginBottom: compact ? 8 : 12,
              opacity: 0.9,
              transition: "width 280ms ease, height 280ms ease, margin-bottom 280ms ease",
            }}
          />
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: compact ? 10.5 : 11.5,
              fontWeight: 500,
              letterSpacing: "0.15em",
              color: "#6B5E52",
              textTransform: "uppercase",
              lineHeight: 1.4,
            }}
          >
            MASTER THE ART OF
          </p>
          <h1
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontSize: compact ? 30 : 36,
              fontWeight: 700,
              fontStyle: "italic",
              color: "#C8522A",
              lineHeight: 1.15,
              marginTop: 2,
              transition: "font-size 280ms ease",
            }}
          >
            connection
          </h1>

          {!compact && (
            <p
              className="mt-2 text-center"
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 14,
                fontWeight: 400,
                color: "#6B5E52",
                lineHeight: 1.5,
                maxWidth: 310,
              }}
            >
              Sign in to keep your chats, memories, and texting style in sync.
            </p>
          )}

          {!compact && (error || successMessage) && (
            <div className="w-full mt-4">
              <AuthFeedback error={error} successMessage={successMessage} />
            </div>
          )}

          <div className={`w-full flex flex-col gap-2.5 ${compact ? "mt-3.5" : "mt-5"}`}>
            {googleButton}
            {!compact && emailToggleClosed}
          </div>

          {compact && (
            <>
              <div
                className="w-full mt-3 rounded-[20px] bg-white"
                style={{
                  border: "1px solid rgba(26, 18, 8, 0.08)",
                  padding: 14,
                  boxShadow: "0 1px 2px rgba(26, 18, 8, 0.03)",
                }}
              >
                <div
                  className="grid grid-cols-3 gap-0.5 rounded-xl p-[3px] mb-3"
                  style={{ backgroundColor: "#F5EFE6" }}
                >
                  {(["signin", "signup", "reset"] as EmailMode[]).map((m) => {
                    const active = mode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => handleModeChange(m)}
                        disabled={loading}
                        aria-pressed={active}
                        className={`h-[40px] rounded-[9px] cursor-pointer transition-colors disabled:cursor-default disabled:opacity-60 ${
                          active
                            ? "bg-white text-[#C8522A] shadow-[0_1px_2px_rgba(26,18,8,0.08)]"
                            : "text-[rgba(26,18,8,0.55)] enabled:hover:text-[#1A1208]"
                        }`}
                        style={{
                          fontFamily: "'DM Sans', sans-serif",
                          fontSize: 13,
                          fontWeight: 600,
                          border: "none",
                        }}
                      >
                        {m === "signin" ? "Sign in" : m === "signup" ? "Sign up" : "Reset"}
                      </button>
                    );
                  })}
                </div>

                <form onSubmit={handleEmailSubmit} noValidate className="flex flex-col">
                  {mode === "signup" && (
                    <>
                      <label htmlFor="auth-display-name" className="sr-only">
                        Display name
                      </label>
                      <input
                        id="auth-display-name"
                        name="name"
                        type="text"
                        autoComplete="name"
                        value={displayName}
                        onChange={(e) => handleDisplayNameChange(e.target.value)}
                        placeholder="Display name (optional)"
                        className={`${inputClass} mb-2.5`}
                        style={{ fontFamily: "'DM Sans', sans-serif" }}
                      />
                    </>
                  )}

                  <label htmlFor="auth-email" className="sr-only">
                    Email
                  </label>
                  <input
                    ref={emailInputRef}
                    id="auth-email"
                    name="email"
                    value={email}
                    onChange={(e) => handleEmailChange(e.target.value)}
                    placeholder="Email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    className={`${inputClass} ${mode !== "reset" ? "mb-2.5" : ""}`}
                    style={{ fontFamily: "'DM Sans', sans-serif" }}
                  />

                  {mode !== "reset" && (
                    <>
                      <label htmlFor="auth-password" className="sr-only">
                        Password
                      </label>
                      <input
                        id="auth-password"
                        name="password"
                        value={password}
                        onChange={(e) => handlePasswordChange(e.target.value)}
                        placeholder="Password"
                        type="password"
                        autoComplete={mode === "signup" ? "new-password" : "current-password"}
                        required
                        minLength={mode === "signup" ? 6 : undefined}
                        aria-describedby={mode === "signup" ? "auth-password-hint" : undefined}
                        className={inputClass}
                        style={{ fontFamily: "'DM Sans', sans-serif" }}
                      />
                      {mode === "signup" && (
                        <p
                          id="auth-password-hint"
                          className="mt-1.5 text-left"
                          style={{
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 12,
                            lineHeight: 1.4,
                            color: "#6B5E52",
                          }}
                        >
                          At least 6 characters.
                        </p>
                      )}
                    </>
                  )}

                  {(error || successMessage) && (
                    <div className="mt-3">
                      <AuthFeedback error={error} successMessage={successMessage} />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="mt-3 w-full flex items-center justify-center gap-2 rounded-[10px] bg-[#A8401C] cursor-pointer transition-colors duration-150 enabled:hover:bg-[#8E3516] disabled:cursor-default disabled:opacity-60"
                    style={{
                      height: 42,
                      border: "none",
                      color: "#FFFFFF",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 14,
                      fontWeight: 600,
                    }}
                  >
                    {pendingAction === "email" && <Spinner light />}
                    {emailSubmitLabel}
                  </button>
                </form>
              </div>

              <button
                type="button"
                onClick={handleToggleEmailForm}
                disabled={loading}
                className="mt-1.5 inline-flex items-center justify-center cursor-pointer rounded-full px-4 py-2.5 transition-colors hover:bg-[rgba(26,18,8,0.04)] hover:text-[#1A1208] disabled:cursor-default disabled:opacity-50"
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13,
                  fontWeight: 500,
                  color: "#6B5E52",
                  background: "none",
                  border: "none",
                }}
              >
                Hide email form
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
