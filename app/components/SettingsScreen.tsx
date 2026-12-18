import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { motion } from "motion/react";
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  LogOut,
  MessageSquareOff,
  Mic,
  Shield,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useAppContext } from "../app-context";
import {
  clearVoiceSamples,
  deleteAllChats,
  getLedger,
  patchLedger,
} from "../../services/chatApi";
import { haptics } from "../utils/haptics";
import { clearUserChatCache } from "../../services/chatCache";
import { useToast } from "./ui/Toast";

const VIBE_OPTIONS = [
  {
    id: "unfiltered" as const,
    label: "Unfiltered",
    desc: "Blunt, funny best friend — calls it out straight with zero sugarcoating.",
  },
  {
    id: "balanced" as const,
    label: "Balanced",
    desc: "Warm and candid banter, dialing back heavy roasting and swearing.",
  },
  {
    id: "gentle" as const,
    label: "Gentle",
    desc: "Extra encouraging, supportive, and grounded — no harsh roasts.",
  },
];

const SURFACE = "#FDFAF5";
const CARD_SHADOW = "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.03)";
const ROW_DIVIDER = "1px solid rgba(26,18,8,0.06)";

function SectionLabel({ children }: { children: string }) {
  return (
    <p
      className="px-1 mb-1.5 mt-3.5 uppercase"
      style={{
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 10.5,
        fontWeight: 600,
        letterSpacing: "0.07em",
        color: "#6B5E52",
      }}
    >
      {children}
    </p>
  );
}

function SkeletonBlock({
  width,
  height = 10,
  pulse = true,
}: {
  width: number | string;
  height?: number;
  pulse?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={pulse ? "block animate-pulse rounded-full" : "block rounded-full"}
      style={{ width, height, backgroundColor: "#EAE1D4" }}
    />
  );
}

function SwitchToggle({
  checked,
  label,
  description,
  onToggle,
  last = false,
}: {
  checked: boolean;
  label: string;
  description: string;
  onToggle: () => void;
  last?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className="w-full cursor-pointer flex items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[#FBF6EE]"
      style={{
        minHeight: 42,
        borderBottom: last ? "none" : ROW_DIVIDER,
        background: "none",
        borderTop: "none",
        borderLeft: "none",
        borderRight: "none",
      }}
    >
      <span className="min-w-0 flex-1 block">
        <span
          className="block"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208" }}
        >
          {label}
        </span>
        <span
          className="block mt-0.5"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.38, color: "#6B5E52" }}
        >
          {description}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="shrink-0 flex items-center justify-center"
        style={{ minHeight: 32, minWidth: 40 }}
      >
        <span
          className="block relative transition-colors"
          style={{
            width: 40,
            height: 24,
            borderRadius: 999,
            backgroundColor: checked ? "#A8401C" : "#DDD3C4",
            padding: 3,
          }}
        >
          <motion.span
            layout
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
            className="block rounded-full"
            style={{
              width: 18,
              height: 18,
              backgroundColor: "#FDFAF5",
              boxShadow: "0 1px 2px rgba(26,18,8,0.22)",
              x: checked ? 16 : 0,
            }}
          />
        </span>
      </span>
    </button>
  );
}

function SkeletonSwitchRow({ last = false, pulse = true }: { last?: boolean; pulse?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="flex items-center justify-between gap-3 px-3 py-2.5"
      style={{ minHeight: 42, borderBottom: last ? "none" : ROW_DIVIDER }}
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <SkeletonBlock width={116} height={10} pulse={pulse} />
        <SkeletonBlock width="68%" height={8} pulse={pulse} />
      </div>
      <span
        className={pulse ? "shrink-0 animate-pulse" : "shrink-0"}
        style={{ width: 40, height: 24, borderRadius: 999, backgroundColor: "#EAE1D4" }}
      />
    </div>
  );
}

function VibeSkeleton({ pulse = true }: { pulse?: boolean }) {
  return (
    <div aria-hidden="true">
      <div
        className={`grid grid-cols-3 gap-1 p-0.5 rounded-[10px]${pulse ? " animate-pulse" : ""}`}
        style={{ backgroundColor: "#F1E9DD" }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="rounded-lg"
            style={{ height: 34, backgroundColor: i === 0 ? "#E6DCCB" : "rgba(230,220,203,0.55)" }}
          />
        ))}
      </div>
      <div className="mt-2 mb-0.5 px-1">
        <SkeletonBlock width="74%" height={9} pulse={pulse} />
      </div>
    </div>
  );
}

function DataActionRow({
  icon: Icon,
  title,
  description,
  disabled = false,
  last = false,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  disabled?: boolean;
  last?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-full flex items-start gap-2.5 text-left px-3 py-2.5${
        disabled ? "" : " cursor-pointer transition-colors hover:bg-[#FBF6EE]"
      }`}
      style={{
        minHeight: 42,
        borderBottom: last ? "none" : ROW_DIVIDER,
        background: "none",
        borderTop: "none",
        borderLeft: "none",
        borderRight: "none",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <Icon
        size={16}
        strokeWidth={2}
        className="shrink-0"
        style={{ marginTop: 2, color: disabled ? "rgba(26,18,8,0.32)" : "#B3261E" }}
      />
      <span className="min-w-0 flex-1 block">
        <span
          className="block"
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13.5,
            fontWeight: 600,
            color: disabled ? "rgba(26,18,8,0.55)" : "#B3261E",
          }}
        >
          {title}
        </span>
        <span
          className="block mt-0.5"
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 12,
            lineHeight: 1.38,
            color: disabled ? "rgba(26,18,8,0.45)" : "rgba(26,18,8,0.55)",
          }}
        >
          {description}
        </span>
      </span>
    </button>
  );
}

function DataConfirmPanel({
  title,
  description,
  actionLabel,
  busyLabel,
  busy,
  last = false,
  onCancel,
  onConfirm,
}: {
  title: string;
  description: string;
  actionLabel: string;
  busyLabel: string;
  busy: boolean;
  last?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="px-3 py-2.5"
      style={{ borderBottom: last ? "none" : ROW_DIVIDER, backgroundColor: "#FBECE6" }}
    >
      <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#9E2A1A", margin: 0 }}>
        {title}
      </p>
      <p
        className="mt-0.5"
        style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.62)", margin: 0 }}
      >
        {description}
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="cursor-pointer flex-1 rounded-[9px] text-[12.5px] font-medium"
          style={{
            height: 34,
            border: "1px solid #E8E0D4",
            backgroundColor: SURFACE,
            color: "#1A1208",
            fontFamily: "'DM Sans', sans-serif",
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="cursor-pointer flex-1 rounded-[9px] text-[12.5px] font-semibold"
          style={{
            height: 34,
            border: "none",
            backgroundColor: "#B3261E",
            color: "#FFFFFF",
            fontFamily: "'DM Sans', sans-serif",
            opacity: busy ? 0.75 : 1,
          }}
        >
          {busy ? busyLabel : actionLabel}
        </button>
      </div>
    </div>
  );
}

export function SettingsScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const {
    authUser,
    userProfile,
    appSettings,
    settingsLoaded,
    settingsLoadError,
    settingsError,
    refreshAppSettings,
    updateSettingsCounts,
    saveAppSettings,
    resetLearnedVoiceSamples,
    signOut,
  } = useAppContext();
  const [confirmScope, setConfirmScope] = useState<"memory" | "chats" | "voice" | null>(null);
  const [busyScope, setBusyScope] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [retryingSettings, setRetryingSettings] = useState(false);

  useEffect(() => {
    void refreshAppSettings();
  }, [refreshAppSettings]);

  const controlsReady = settingsLoaded && !settingsLoadError;
  const loadingSettings = !controlsReady && !settingsLoadError;
  const sampleCount = userProfile?.sampleCount ?? userProfile?.learnedSamples?.length ?? 0;
  const canResetVoice = sampleCount > 0;
  const canClearMemories = controlsReady && appSettings.memoryCount > 0;
  const canDeleteAllChats = controlsReady && appSettings.threadCount > 0;
  const bannerError = settingsLoadError ?? settingsError;

  useEffect(() => {
    if (
      (confirmScope === "voice" && !canResetVoice) ||
      (confirmScope === "memory" && !canClearMemories) ||
      (confirmScope === "chats" && !canDeleteAllChats)
    ) {
      setConfirmScope(null);
    }
  }, [confirmScope, canResetVoice, canClearMemories, canDeleteAllChats]);

  const handleBack = () => {
    const idx =
      typeof window !== "undefined"
        ? (window.history.state as { idx?: number } | null)?.idx
        : undefined;
    if (typeof idx === "number" && idx > 0) {
      navigate(-1);
    } else {
      navigate("/chat", { replace: true });
    }
  };

  const handleRetrySettings = async () => {
    if (retryingSettings) return;
    setRetryingSettings(true);
    try {
      await refreshAppSettings();
    } finally {
      setRetryingSettings(false);
    }
  };

  const updateSetting = async (patch: Parameters<typeof saveAppSettings>[0]) => {
    if (!controlsReady) return;
    const saved = await saveAppSettings(patch);
    if (!saved) toast("Couldn’t save that setting. Try again.", "error");
  };

  const handleResetVoice = async () => {
    if (busyScope || !canResetVoice) return;
    setBusyScope("voice");
    try {
      await clearVoiceSamples();
      resetLearnedVoiceSamples();
      toast("Reset learned voice samples.", "success");
      // A refresh failure surfaces in the settings banner; the local profile already reflects the reset.
      await refreshAppSettings();
    } catch {
      toast("Couldn’t reset learned voice samples. Try again.", "error");
    } finally {
      setBusyScope(null);
      setConfirmScope(null);
    }
  };

  const handleClearMemories = async () => {
    if (busyScope || !canClearMemories) return;
    setBusyScope("memory");
    try {
      const data = await getLedger();
      await patchLedger({ revision: data.revision, op: "clear" });
      updateSettingsCounts({ memoryCount: 0 });
      toast("Cleared all saved memories.", "success");
      // Refresh confirms server truth; if it fails, counts stay accurate optimistically and the banner explains why.
      await refreshAppSettings();
    } catch {
      toast("Couldn’t clear memories right now.", "error");
    } finally {
      setBusyScope(null);
      setConfirmScope(null);
    }
  };

  const handleDeleteAllChats = async () => {
    if (busyScope || !canDeleteAllChats) return;
    setBusyScope("chats");
    try {
      await deleteAllChats();
      if (authUser?.uid) clearUserChatCache(authUser.uid);
      updateSettingsCounts({ threadCount: 0 });
      toast("Deleted all saved chats.", "success");
      await refreshAppSettings();
    } catch {
      toast("Couldn’t delete chats right now.", "error");
    } finally {
      setBusyScope(null);
      setConfirmScope(null);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    haptics.light();
    try {
      await signOut();
      navigate("/auth", { replace: true });
    } catch {
      toast("Couldn’t sign out. Try again.", "error");
      setSigningOut(false);
    }
  };

  const initial = (authUser?.displayName || authUser?.email || "U").slice(0, 1).toUpperCase();
  const settingsPendingDesc = settingsLoadError
    ? "Unavailable until settings load."
    : "Checking saved data…";
  const voiceDescription = canResetVoice
    ? "Clears samples and cadence notes learned from your chats. Manual samples stay."
    : "No learned samples yet — upload chat screenshots to teach Kai.";
  const memoryDescription = !controlsReady
    ? settingsPendingDesc
    : canClearMemories
      ? "Removes everything Kai remembers. Your chats and voice profile stay."
      : "No saved memories yet.";
  const chatsDescription = !controlsReady
    ? settingsPendingDesc
    : canDeleteAllChats
      ? "Deletes saved chats, screenshots, and voice notes. Memories and voice stay."
      : "No saved chats yet.";

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(64px + env(safe-area-inset-bottom))" }}
    >
      <div
        className="relative z-10 px-3 sm:px-4 max-w-[520px] mx-auto"
        style={{ paddingTop: "calc(10px + env(safe-area-inset-top))" }}
      >
        <header className="flex items-center gap-2.5 mb-1">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Back to Chat"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: SURFACE,
              border: "none",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.09)",
            }}
          >
            <ChevronLeft size={18} color="#1A1208" />
          </button>
          <div className="min-w-0">
            <h1
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 25,
                fontWeight: 700,
                lineHeight: 1.05,
                color: "#1A1208",
                letterSpacing: "-0.02em",
              }}
            >
              Settings
            </h1>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52" }}>
              How Kai talks and remembers
            </p>
          </div>
        </header>

        {bannerError && (
          <div
            role="alert"
            className="mt-2.5 flex items-center gap-2.5 px-3 py-2 rounded-[11px]"
            style={{
              backgroundColor: "#FBECE6",
              boxShadow: "0 0 0 1px rgba(179,38,30,0.22)",
              fontFamily: "'DM Sans', sans-serif",
            }}
          >
            <span className="flex-1" style={{ fontSize: 12.5, lineHeight: 1.4, color: "#9E2A1A" }}>
              {bannerError}
            </span>
            <button
              type="button"
              onClick={() => void handleRetrySettings()}
              disabled={retryingSettings}
              className="cursor-pointer shrink-0 rounded-[8px] text-[12px] font-semibold"
              style={{
                height: 30,
                padding: "0 11px",
                border: "1px solid rgba(179,38,30,0.3)",
                backgroundColor: SURFACE,
                color: "#B3261E",
                fontFamily: "'DM Sans', sans-serif",
                opacity: retryingSettings ? 0.7 : 1,
              }}
            >
              {retryingSettings ? "Retrying…" : "Retry"}
            </button>
          </div>
        )}

        <SectionLabel>Kai’s Vibe</SectionLabel>
        <div style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW, padding: 8 }}>
          {controlsReady ? (
            <>
              <div
                role="radiogroup"
                aria-label="Kai's vibe"
                className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[10px]"
                style={{ backgroundColor: "#EFE8DC" }}
              >
                {VIBE_OPTIONS.map((opt) => {
                  const active = appSettings.vibe === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        haptics.light();
                        void updateSetting({ vibe: opt.id });
                      }}
                      className="cursor-pointer px-2 rounded-[8px] text-[12.5px] font-semibold transition-all flex items-center justify-center active:scale-[0.98]"
                      style={{
                        height: 34,
                        fontFamily: "'DM Sans', sans-serif",
                        backgroundColor: active ? SURFACE : "transparent",
                        color: active ? "#A8401C" : "rgba(26,18,8,0.6)",
                        boxShadow: active ? "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.06)" : "none",
                        border: "none",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p
                className="mt-2 mb-0.5 px-1"
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "#6B5E52" }}
              >
                {VIBE_OPTIONS.find((v) => v.id === appSettings.vibe)?.desc}
              </p>
            </>
          ) : (
            <VibeSkeleton pulse={loadingSettings} />
          )}
        </div>

        <SectionLabel>Memory &amp; Your Style</SectionLabel>
        <div className="overflow-hidden" style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW }}>
          <button
            type="button"
            onClick={() => navigate("/settings/memory")}
            className="cursor-pointer w-full flex items-center text-left px-3 py-2.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ minHeight: 42, borderBottom: ROW_DIVIDER, background: "none", borderTop: "none", borderLeft: "none", borderRight: "none" }}
          >
            <span className="flex items-center gap-2.5 flex-1 min-w-0">
              <Brain size={16} color="#A8401C" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208" }}>
                  Memory
                </span>
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52" }}>
                  What Kai remembers across chats
                </span>
              </span>
            </span>
            <span
              className="mr-1.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono shrink-0"
              style={{
                backgroundColor: "#F5E8E0",
                color: "#9E3B1A",
                fontFamily: "'JetBrains Mono', monospace",
              }}
            >
              {controlsReady ? `${appSettings.memoryCount}/${appSettings.memoryCap}` : "—"}
            </span>
            <ChevronRight size={15} color="rgba(26,18,8,0.35)" />
          </button>

          <button
            type="button"
            onClick={() => navigate("/voice")}
            className="cursor-pointer w-full flex items-center text-left px-3 py-2.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ minHeight: 42, borderBottom: ROW_DIVIDER, background: "none", borderTop: "none", borderLeft: "none", borderRight: "none" }}
          >
            <span className="flex items-center gap-2.5 flex-1 min-w-0">
              <Mic size={16} color="#A8401C" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208" }}>
                  My Voice
                </span>
                <span className="block truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52" }}>
                  {sampleCount > 0 ? `${sampleCount} learned texting samples` : "Teach Kai how you text"}
                </span>
              </span>
            </span>
            <ChevronRight size={15} color="rgba(26,18,8,0.35)" />
          </button>

          {controlsReady ? (
            <>
              <SwitchToggle
                checked={appSettings.autoSaveMemory}
                label="Auto-save memories"
                description="Remember details you share across chats."
                onToggle={() => {
                  haptics.light();
                  void updateSetting({ autoSaveMemory: !appSettings.autoSaveMemory });
                }}
              />
              <SwitchToggle
                last
                checked={appSettings.autoLearnVoice}
                label="Auto-learn your style"
                description="Learn from your outgoing screenshots and edits you mark as sent."
                onToggle={() => {
                  haptics.light();
                  void updateSetting({ autoLearnVoice: !appSettings.autoLearnVoice });
                }}
              />
            </>
          ) : (
            <>
              <SkeletonSwitchRow pulse={loadingSettings} />
              <SkeletonSwitchRow last pulse={loadingSettings} />
            </>
          )}
        </div>

        <SectionLabel>Experience &amp; Privacy</SectionLabel>
        <div className="overflow-hidden" style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW }}>
          {controlsReady ? (
            <SwitchToggle
              checked={appSettings.hapticsEnabled}
              label="Haptic feedback"
              description="Light vibration taps on swipe-to-reply, recording, and sending."
              onToggle={() => {
                const next = !appSettings.hapticsEnabled;
                void updateSetting({ hapticsEnabled: next });
                if (next) setTimeout(() => haptics.light(), 20);
              }}
            />
          ) : (
            <SkeletonSwitchRow pulse={loadingSettings} />
          )}
          <button
            type="button"
            onClick={() => navigate("/chat/incognito")}
            className="cursor-pointer w-full flex items-center text-left px-3 py-2.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ minHeight: 42, background: "none", border: "none" }}
          >
            <span className="flex items-center gap-2.5 flex-1 min-w-0">
              <Shield size={16} color="#A8401C" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208" }}>
                  Incognito chat
                </span>
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52" }}>
                  Chats disappear when you leave. Kai can still use saved memory.
                </span>
              </span>
            </span>
            <ChevronRight size={15} color="rgba(26,18,8,0.35)" />
          </button>
        </div>
        <p
          className="px-1.5 mt-1.5"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, lineHeight: 1.4, color: "#6B5E52" }}
        >
          Screenshots and voice notes stay scoped to your account and are never used for ads or sold to third parties.
        </p>

        <SectionLabel>Account</SectionLabel>
        <div
          className="flex items-center gap-2.5 px-3 py-2.5"
          style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW }}
        >
          <div
            className="flex items-center justify-center shrink-0 rounded-full font-semibold"
            style={{
              width: 34,
              height: 34,
              backgroundColor: "#F5E8E0",
              color: "#A8401C",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
            }}
          >
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208", margin: 0 }}
            >
              {authUser?.displayName || "Signed in"}
            </p>
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "#6B5E52", margin: 0 }}
            >
              {authUser?.email || "Active session"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="cursor-pointer inline-flex items-center justify-center gap-1.5 px-3 rounded-[9px] text-[12px] font-semibold transition-colors hover:bg-[#F5E8E0] shrink-0 active:scale-[0.98]"
            style={{
              height: 32,
              fontFamily: "'DM Sans', sans-serif",
              color: "#9E3B1A",
              backgroundColor: "#FBF4EE",
              border: "1px solid rgba(168,64,28,0.22)",
              opacity: signingOut ? 0.65 : 1,
            }}
          >
            <LogOut size={12} />
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>

        <SectionLabel>Data Controls</SectionLabel>
        <div className="overflow-hidden" style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW }}>
          {confirmScope === "voice" && canResetVoice ? (
            <DataConfirmPanel
              title="Reset learned voice samples?"
              description="Clears samples and cadence notes learned from your chats. Manual samples stay."
              actionLabel="Reset"
              busyLabel="Resetting…"
              busy={busyScope === "voice"}
              onCancel={() => setConfirmScope(null)}
              onConfirm={() => void handleResetVoice()}
            />
          ) : (
            <DataActionRow
              icon={Mic}
              title="Reset learned voice samples"
              description={voiceDescription}
              disabled={!canResetVoice}
              onClick={() => {
                if (canResetVoice) setConfirmScope("voice");
              }}
            />
          )}

          {confirmScope === "memory" && canClearMemories ? (
            <DataConfirmPanel
              title={`Clear all ${appSettings.memoryCount} saved memories?`}
              description="Removes all saved memories. Your chats and voice profile stay."
              actionLabel="Clear"
              busyLabel="Clearing…"
              busy={busyScope === "memory"}
              onCancel={() => setConfirmScope(null)}
              onConfirm={() => void handleClearMemories()}
            />
          ) : (
            <DataActionRow
              icon={MessageSquareOff}
              title="Clear all saved memories"
              description={memoryDescription}
              disabled={!canClearMemories}
              onClick={() => {
                if (canClearMemories) setConfirmScope("memory");
              }}
            />
          )}

          {confirmScope === "chats" && canDeleteAllChats ? (
            <DataConfirmPanel
              last
              title={`Delete all ${appSettings.threadCount} saved chats?`}
              description="Permanently deletes all saved chats and their uploaded screenshots and voice notes. Memories and your voice profile stay."
              actionLabel="Delete all"
              busyLabel="Deleting…"
              busy={busyScope === "chats"}
              onCancel={() => setConfirmScope(null)}
              onConfirm={() => void handleDeleteAllChats()}
            />
          ) : (
            <DataActionRow
              last
              icon={Trash2}
              title="Delete all saved chats"
              description={chatsDescription}
              disabled={!canDeleteAllChats}
              onClick={() => {
                if (canDeleteAllChats) setConfirmScope("chats");
              }}
            />
          )}
        </div>
        <p
          className="px-2 mt-2"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.45, color: "#6B5E52" }}
        >
          These actions can’t be undone.
        </p>
      </div>
    </div>
  );
}
