import React, { Suspense, lazy } from "react";
import { createBrowserRouter, Navigate, Outlet, useLocation } from "react-router";
import { SplashScreen } from "./components/SplashScreen";
import { AuthScreen } from "./components/AuthScreen";
import { NotFoundScreen } from "./components/NotFoundScreen";
import { TabBar } from "./components/TabBar";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useAppContext } from "./app-context";

const QuickModeScreen = lazy(() =>
  import("./components/QuickModeScreen").then((m) => ({ default: m.QuickModeScreen }))
);
const HistoryScreen = lazy(() =>
  import("./components/HistoryScreen").then((m) => ({ default: m.HistoryScreen }))
);
const ChatScreen = lazy(() =>
  import("./components/ChatScreen").then((m) => ({ default: m.ChatScreen }))
);
const SettingsScreen = lazy(() =>
  import("./components/SettingsScreen").then((m) => ({ default: m.SettingsScreen }))
);
const MemoryScreen = lazy(() =>
  import("./components/MemoryScreen").then((m) => ({ default: m.MemoryScreen }))
);
const MyVoiceScreen = lazy(() =>
  import("./components/MyVoiceScreen").then((m) => ({ default: m.MyVoiceScreen }))
);
const OnboardingScreen = lazy(() =>
  import("./components/OnboardingScreen").then((m) => ({ default: m.OnboardingScreen }))
);

function ScreenFallback() {
  return (
    <div
      className="min-h-screen flex items-center justify-center"
      style={{ backgroundColor: "#F5EFE6" }}
    >
      <div
        className="animate-spin"
        style={{
          width: 30,
          height: 30,
          borderRadius: "50%",
          border: "2px solid #E8E0D4",
          borderTopColor: "#C8522A",
        }}
        role="status"
        aria-label="Loading screen"
      />
    </div>
  );
}

/** Lazy screens load in their own chunk; each gets a crash boundary + loader. */
function LazyScreen({ children }: { children: React.ReactNode }) {
  const { authUser } = useAppContext();
  return (
    <ErrorBoundary label="screen" signedIn={Boolean(authUser)}>
      <Suspense fallback={<ScreenFallback />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

const RETURN_PATH_KEY = "rizzbot_auth_return_to";

/** Only allow same-origin, non-auth return destinations. */
const getSafeReturnPath = (value: unknown): string | null =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.startsWith("/auth")
    ? value
    : null;

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { authUser, authLoading } = useAppContext();
  const location = useLocation();
  if (authLoading) return <ScreenFallback />;
  if (!authUser) {
    const from = getSafeReturnPath(
      `${location.pathname}${location.search}${location.hash}`
    );
    if (from) {
      try {
        sessionStorage.setItem(RETURN_PATH_KEY, from);
      } catch {
        // Storage unavailable — router state still carries the path.
      }
    }
    return <Navigate to="/auth" replace state={{ from }} />;
  }
  return children;
}

function RouteBoundary({ label, children }: { label: string; children: React.ReactNode }) {
  const { authUser } = useAppContext();
  return (
    <ErrorBoundary label={label} signedIn={Boolean(authUser)}>
      {children}
    </ErrorBoundary>
  );
}

function SplashRoute() {
  const { authUser, authLoading } = useAppContext();
  if (!authLoading && authUser) return <Navigate to="/chat" replace />;
  return (
    <RouteBoundary label="splash">
      <SplashScreen />
    </RouteBoundary>
  );
}

function OnboardingRoute() {
  const { authUser, authLoading } = useAppContext();
  if (authLoading) return <ScreenFallback />;
  if (authUser) return <Navigate to="/chat" replace />;
  return (
    <LazyScreen>
      <OnboardingScreen />
    </LazyScreen>
  );
}

function AuthRoute() {
  return (
    <RouteBoundary label="auth">
      <AuthScreen />
    </RouteBoundary>
  );
}

function NotFoundRoute() {
  const { authUser } = useAppContext();
  return (
    <RouteBoundary label="not-found">
      <NotFoundScreen isSignedIn={Boolean(authUser)} />
    </RouteBoundary>
  );
}

function TabBarLayoutRoute() {
  return (
    <RouteBoundary label="tabbar">
      <TabBarLayout />
    </RouteBoundary>
  );
}

/** Layout that persists the TabBar across all main authenticated pages */
function TabBarLayout() {
  return (
    <>
      <Outlet />
      <TabBar />
    </>
  );
}

function RedirectToChat() {
  return <Navigate to="/chat" replace />;
}

function ProtectedQuick() {
  return (
    <RequireAuth>
      <LazyScreen><QuickModeScreen /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedHistoryNew() {
  return (
    <RequireAuth>
      <LazyScreen><HistoryScreen /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedVoiceNew() {
  return (
    <RequireAuth>
      <LazyScreen><MyVoiceScreen /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedChat() {
  return (
    <RequireAuth>
      <LazyScreen><ChatScreen /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedChatIncognito() {
  return (
    <RequireAuth>
      <LazyScreen><ChatScreen incognito /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedSettings() {
  return (
    <RequireAuth>
      <LazyScreen><SettingsScreen /></LazyScreen>
    </RequireAuth>
  );
}

function ProtectedMemory() {
  return (
    <RequireAuth>
      <LazyScreen><MemoryScreen /></LazyScreen>
    </RequireAuth>
  );
}

export const router = createBrowserRouter([
  { path: "/", Component: SplashRoute },
  { path: "/onboarding", Component: OnboardingRoute },
  { path: "/auth", Component: AuthRoute },
  { path: "*", Component: NotFoundRoute },
  {
    // Layout route: renders TabBar once, persists across all child pages
    Component: TabBarLayoutRoute,
    children: [
      { path: "/home", Component: RedirectToChat },
      { path: "/chat", Component: ProtectedChat },
      { path: "/chat/incognito", Component: ProtectedChatIncognito },
      { path: "/chat/:threadId", Component: ProtectedChat },
      { path: "/settings", Component: ProtectedSettings },
      { path: "/settings/memory", Component: ProtectedMemory },
      { path: "/quick", Component: ProtectedQuick },
      { path: "/practice", Component: RedirectToChat },
      { path: "/tactical-report", Component: RedirectToChat },
      { path: "/therapist", Component: RedirectToChat },
      { path: "/therapist-close", Component: RedirectToChat },
      { path: "/history", Component: ProtectedHistoryNew },
      { path: "/voice", Component: ProtectedVoiceNew },
    ],
  },
]);

