import React from "react";
import {
  canAutoRecoverFromChunkError,
  claimChunkRecovery,
  isChunkLoadError,
} from "../utils/chunkRecovery";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  label?: string;
  signedIn?: boolean;
}

interface ErrorBoundaryState {
  error: Error | null;
  recovering: boolean;
}

function clearQuickSessionState() {
  try {
    // Drop potentially corrupt in-memory draft state so the crash doesn't loop
    const doomed: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith("quick_")) doomed.push(k);
    }
    doomed.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // sessionStorage unavailable
  }
}

const primaryButtonStyle: React.CSSProperties = {
  height: 48,
  borderRadius: 999,
  border: "none",
  backgroundColor: "#A8401C",
  color: "#FFFFFF",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  fontWeight: 600,
  cursor: "pointer",
  padding: "0 28px",
  boxShadow: "0 4px 14px rgba(168, 64, 28, 0.22)",
};

const secondaryButtonStyle: React.CSSProperties = {
  height: 48,
  borderRadius: 999,
  border: "1px solid #E8E0D4",
  backgroundColor: "transparent",
  color: "rgba(26, 18, 8, 0.72)",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  fontWeight: 600,
  cursor: "pointer",
  padding: "0 28px",
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, recovering: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const normalized = error instanceof Error ? error : new Error(String(error));
    return {
      error: normalized,
      recovering: isChunkLoadError(normalized) && canAutoRecoverFromChunkError(),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // A stale lazy chunk is almost always fixed by fetching the current shell once.
    if (this.state.recovering && isChunkLoadError(error)) {
      if (claimChunkRecovery()) {
        window.location.reload();
        return;
      }
      this.setState({ recovering: false });
    }
    console.error(`[ErrorBoundary${this.props.label ? `:${this.props.label}` : ""}]`, error, info.componentStack);
  }

  private handleReload = () => {
    clearQuickSessionState();
    window.location.reload();
  };

  private handleBackToChat = () => {
    clearQuickSessionState();
    window.location.replace("/chat");
  };

  render() {
    if (this.state.recovering) {
      return (
        <div
          aria-busy="true"
          className="min-h-[100svh] grid place-items-center"
          style={{ backgroundColor: "#F5EFE6" }}
        >
          <span role="status" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.62)" }}>
            Refreshing…
          </span>
        </div>
      );
    }
    if (!this.state.error) return this.props.children;

    const { error } = this.state;
    const { signedIn = false } = this.props;
    const chunkFailed = isChunkLoadError(error);
    const title = chunkFailed ? "That screen didn't load." : "That screen crashed.";
    const message = chunkFailed
      ? "This screen may have changed or your connection dropped. Reload to try again."
      : signedIn
        ? "Your saved history is safe. Reload to try again, or head back to chat."
        : "Something went wrong on this screen. Reload to try again.";

    return (
      <div
        role="alert"
        className="min-h-[100svh] flex items-center justify-center"
        style={{
          backgroundColor: "#F5EFE6",
          padding:
            "calc(24px + env(safe-area-inset-top)) calc(20px + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) calc(20px + env(safe-area-inset-left))",
        }}
      >
        <div className="text-center" style={{ maxWidth: 340 }}>
          <p
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontSize: 30,
              fontStyle: "italic",
              color: "#1A1208",
            }}
          >
            {title}
          </p>
          <p
            style={{
              marginTop: 8,
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              color: "rgba(26,18,8,0.62)",
              lineHeight: 1.6,
            }}
          >
            {message}
          </p>
          <div
            style={{
              marginTop: 18,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
            }}
          >
            <button type="button" onClick={this.handleReload} style={primaryButtonStyle}>
              Reload
            </button>
            {signedIn && (
              <button type="button" onClick={this.handleBackToChat} style={secondaryButtonStyle}>
                Back to Chat
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
