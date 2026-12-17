import { useNavigate } from "react-router";
import { GrainOverlay } from "./GrainOverlay";
import { MicroIllustrations } from "./MicroIllustrations";

export function NotFoundScreen({ isSignedIn = false }: { isSignedIn?: boolean }) {
    const navigate = useNavigate();
    const destination = isSignedIn ? "/chat" : "/";
    const ctaLabel = isSignedIn ? "Back to Chat →" : "Back to Start →";

    return (
        <div
            className="relative min-h-[100svh] flex flex-col items-center justify-center"
            style={{
                backgroundColor: "#F5EFE6",
                padding:
                    "calc(24px + env(safe-area-inset-top)) calc(24px + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) calc(24px + env(safe-area-inset-left))",
            }}
        >
            <GrainOverlay />
            <div className="pointer-events-none absolute inset-0">
                <MicroIllustrations />
            </div>
            <div className="relative z-10 text-center w-full max-w-[320px]">
                <p
                    aria-hidden="true"
                    style={{
                        fontFamily: "'Cormorant Garamond', serif",
                        fontSize: "clamp(72px, 24vw, 96px)",
                        fontWeight: 800,
                        color: "rgba(200, 82, 42, 0.16)",
                        lineHeight: 1,
                    }}
                >
                    404
                </p>
                <p
                    style={{
                        fontFamily: "'Cormorant Garamond', serif",
                        fontSize: 28,
                        fontWeight: 700,
                        fontStyle: "italic",
                        color: "#1A1208",
                        marginTop: -12,
                        lineHeight: 1.2,
                    }}
                >
                    Wrong chat, maybe?
                </p>
                <p
                    style={{
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 14,
                        color: "rgba(26,18,8,0.62)",
                        marginTop: 12,
                        lineHeight: 1.55,
                    }}
                >
                    This page doesn't exist. Let's get you back on track.
                </p>
                <button
                    type="button"
                    onClick={() => navigate(destination, { replace: true })}
                    className="hover-scale fade-press cursor-pointer"
                    style={{
                        margin: "28px auto 0",
                        backgroundColor: "#A8401C",
                        color: "#FFFFFF",
                        border: "none",
                        borderRadius: 100,
                        width: "100%",
                        maxWidth: 320,
                        height: 48,
                        padding: "0 24px",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 15,
                        fontWeight: 600,
                        boxShadow: "0 4px 14px rgba(168, 64, 28, 0.25)",
                    }}
                >
                    {ctaLabel}
                </button>
            </div>
        </div>
    );
}
