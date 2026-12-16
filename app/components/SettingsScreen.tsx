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
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useAppContext } from "../app-context";
import {
  clearVoiceSamples,
  deleteAllChats,
  getLedger,
  patchLedger,
} from "../../services/chatApi";
import { haptics } from "../utils/haptics";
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

function SectionLabel({ children }: { children: string }) {
  return (
    <p
      className="px-1 mb-2 mt-5 uppercase"
      style={{
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: "0.08em",
        color: "rgba(26, 18, 8, 0.45)",
      }}
    >
      {children}
    </p>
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
      className="w-full cursor-pointer flex items-center justify-between gap-3 px-4 py-3.5 text-left"
      style={{
        minHeight: 48,
        borderBottom: last ? "none" : "1px solid rgba(26,18,8,0.06)",
        background: "none",
        borderTop: "none",
        borderLeft: "none",
        borderRight: "none",
      }}
    >
      <span className="min-w-0 flex-1 block">
        <span
          className="block"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, color: "#1A1208" }}
        >
          {label}
        </span>
        <span
          className="block mt-0.5"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "rgba(26,18,8,0.55)" }}
        >
          {description}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="shrink-0 flex items-center justify-center"
        style={{ minHeight: 44, minWidth: 46 }}
      >
        <span
          className="block relative transition-colors"
          style={{
            width: 46,
            height: 28,
            borderRadius: 999,
            backgroundColor: checked ? "#C8522A" : "#DDD3C4",
            padding: 3,
          }}
        >
          <motion.span
            layout
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
            className="block rounded-full"
            style={{
              width: 22,
              height: 22,
              backgroundColor: "#FDFAF5",
              boxShadow: "0 1px 3px rgba(26,18,8,0.22)",
              x: checked ? 18 : 0,
            }}
          />
        </span>
      </span>
    </button>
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
    refreshAppSettings,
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

  const sampleCount = userProfile?.sampleCount ?? userProfile?.learnedSamples?.length ?? 0;
  const canResetVoice = sampleCount > 0;
  const canClearMemories = settingsLoaded && appSettings.memoryCount > 0;
  const canDeleteAllChats = settingsLoaded && appSettings.threadCount > 0;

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
    const saved = await saveAppSettings(patch);
    if (!saved) toast("Couldn’t save that setting. Try again.", "error");
  };

  const handleResetVoice = async () => {
    if (busyScope || !canResetVoice) return;
    setBusyScope("voice");
    try {
      await clearVoiceSamples();
      resetLearnedVoiceSamples();
      await refreshAppSettings();
      haptics.success();
      toast("Reset learned voice samples.", "success");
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
      await refreshAppSettings();
      haptics.success();
      toast("Cleared all saved memories.", "success");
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
      await refreshAppSettings();
      haptics.success();
      toast("Deleted all saved chats.", "success");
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

  return (
    <div className="relative min-h-screen pb-[96px]" style={{ backgroundColor: "#F5EFE6" }}>
      <div className="relative z-10 px-4 sm:px-5 pt-4 max-w-[540px] mx-auto">
        <header className="flex items-center gap-3 mb-2">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Back to Chat"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}
          >
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <div>
            <h1
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 30,
                fontWeight: 700,
                lineHeight: 1.05,
                color: "#1A1208",
                letterSpacing: "-0.02em",
              }}
            >
              Settings
            </h1>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>
              Kai’s vibe, memory, writing style &amp; account
            </p>
          </div>
        </header>

        {settingsLoadError && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-3 px-3.5 py-2.5 rounded-xl"
            style={{
              backgroundColor: "#FBECE6",
              border: "1px solid rgba(179,38,30,0.22)",
              fontFamily: "'DM Sans', sans-serif",
            }}
          >
            <span className="flex-1" style={{ fontSize: 13, lineHeight: 1.4, color: "#9E2A1A" }}>
              {settingsLoadError}
            </span>
            <button
              type="button"
              onClick={() => void handleRetrySettings()}
              disabled={retryingSettings}
              className="cursor-pointer shrink-0 rounded-full text-xs font-semibold"
              style={{
                minHeight: 44,
                padding: "0 16px",
                border: "1px solid rgba(179,38,30,0.35)",
                backgroundColor: "#FDFAF5",
                color: "#B3261E",
                fontFamily: "'DM Sans', sans-serif",
                opacity: retryingSettings ? 0.7 : 1,
              }}
            >
              {retryingSettings ? "Retrying…" : "Retry"}
            </button>
          </div>
        )}

        <SectionLabel>Account</SectionLabel>
        <div
          className="flex items-center gap-3 px-4 py-3.5"
          style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)" }}
        >
          <div
            className="flex items-center justify-center shrink-0 rounded-full font-semibold"
            style={{
              width: 42,
              height: 42,
              backgroundColor: "#F5E8E0",
              color: "#C8522A",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 16,
            }}
          >
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, color: "#1A1208" }}
            >
              {authUser?.displayName || authUser?.email || "Signed in"}
            </p>
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)" }}
            >
              {authUser?.email || "Active session"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="cursor-pointer inline-flex items-center justify-center gap-1.5 px-3.5 rounded-full text-xs font-semibold transition-colors hover:bg-[#F5E8E0] shrink-0"
            style={{
              minHeight: 44,
              fontFamily: "'DM Sans', sans-serif",
              color: "#9E3B1A",
              backgroundColor: "#FBF4EE",
              border: "1px solid rgba(200,82,42,0.22)",
              opacity: signingOut ? 0.65 : 1,
            }}
          >
            <LogOut size={13} />
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>

        <SectionLabel>Kai’s Vibe</SectionLabel>
        <div
          className="p-3.5"
          style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)" }}
        >
          <div className="flex items-center gap-2 mb-2.5">
            <SlidersHorizontal size={15} color="#C8522A" />
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>
              How Kai talks to you
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Kai's vibe"
            className="grid grid-cols-3 gap-1.5 p-1 rounded-xl"
            style={{ backgroundColor: "#F4EDE2" }}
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
                  className="cursor-pointer py-2 px-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center"
                  style={{
                    minHeight: 44,
                    fontFamily: "'DM Sans', sans-serif",
                    backgroundColor: active ? "#FDFAF5" : "transparent",
                    color: active ? "#C8522A" : "rgba(26,18,8,0.62)",
                    boxShadow: active ? "0 1px 4px rgba(26,18,8,0.08)" : "none",
                    border: active ? "1px solid rgba(200,82,42,0.22)" : "1px solid transparent",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p
            className="mt-2.5 px-0.5"
            style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.45, color: "rgba(26,18,8,0.58)" }}
          >
            {VIBE_OPTIONS.find((v) => v.id === appSettings.vibe)?.desc}
          </p>
        </div>

        <SectionLabel>Memory &amp; Your Style</SectionLabel>
        <div
          className="overflow-hidden"
          style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)" }}
        >
          <button
            type="button"
            onClick={() => navigate("/settings/memory")}
            className="cursor-pointer w-full flex items-center text-left px-4 py-3.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ borderBottom: "1px solid rgba(26,18,8,0.06)", background: "none", borderTop: "none", borderLeft: "none", borderRight: "none" }}
          >
            <span className="flex items-center gap-3 flex-1 min-w-0">
              <Brain size={19} color="#C8522A" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, color: "#1A1208" }}>
                  Memory
                </span>
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.55)" }}>
                  What Kai remembers across chats
                </span>
              </span>
            </span>
            <span
              className="mr-2 px-2 py-0.5 rounded-full text-[11px] font-mono shrink-0"
              style={{
                backgroundColor: "#F5E8E0",
                color: "#9E3B1A",
                fontFamily: "'JetBrains Mono', monospace",
              }}
            >
              {settingsLoaded ? `${appSettings.memoryCount}/${appSettings.memoryCap}` : "—"}
            </span>
            <ChevronRight size={17} color="rgba(26,18,8,0.35)" />
          </button>

          <button
            type="button"
            onClick={() => navigate("/voice")}
            className="cursor-pointer w-full flex items-center text-left px-4 py-3.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ borderBottom: "1px solid rgba(26,18,8,0.06)", background: "none", borderTop: "none", borderLeft: "none", borderRight: "none" }}
          >
            <span className="flex items-center gap-3 flex-1 min-w-0">
              <Mic size={19} color="#C8522A" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, color: "#1A1208" }}>
                  My Voice
                </span>
                <span className="block truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.55)" }}>
                  {sampleCount > 0 ? `${sampleCount} learned texting samples` : "Teach Kai & Quick Mode how you text"}
                </span>
              </span>
            </span>
            <ChevronRight size={17} color="rgba(26,18,8,0.35)" />
          </button>

          <SwitchToggle
            checked={appSettings.autoSaveMemory}
            label="Auto-save memories"
            description="Let Kai note names, timelines, and recurring dynamics automatically."
            onToggle={() => {
              haptics.light();
              void updateSetting({ autoSaveMemory: !appSettings.autoSaveMemory });
            }}
          />

          <SwitchToggle
            last
            checked={appSettings.autoLearnVoice}
            label="Auto-learn your style"
            description="Subtly refine your voice profile when you upload chat screenshots."
            onToggle={() => {
              haptics.light();
              void updateSetting({ autoLearnVoice: !appSettings.autoLearnVoice });
            }}
          />
        </div>

        <SectionLabel>Experience &amp; Privacy</SectionLabel>
        <div
          className="overflow-hidden"
          style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)" }}
        >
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
          <button
            type="button"
            onClick={() => navigate("/chat/incognito")}
            className="cursor-pointer w-full flex items-center text-left px-4 py-3.5 transition-colors hover:bg-[#FBF6EE]"
            style={{ background: "none", border: "none" }}
          >
            <span className="flex items-center gap-3 flex-1 min-w-0">
              <Shield size={19} color="#C8522A" className="shrink-0" />
              <span className="min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 600, color: "#1A1208" }}>
                  Incognito chat
                </span>
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.55)" }}>
                  Off-the-record chat - nothing saved here; saved memory can still be used
                </span>
              </span>
            </span>
            <ChevronRight size={17} color="rgba(26,18,8,0.35)" />
          </button>
        </div>
        <p
          className="px-2 mt-2"
          style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.45, color: "rgba(26,18,8,0.48)" }}
        >
          Screenshots and voice notes stay scoped to your account and are never used for ads or sold to third parties.
        </p>

        <SectionLabel>Data Controls</SectionLabel>
        <div
          className="overflow-hidden"
          style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)" }}
        >
          {confirmScope === "voice" && canResetVoice ? (
            <div className="px-4 py-3.5" style={{ borderBottom: "1px solid rgba(26,18,8,0.06)", backgroundColor: "#FBECE6" }}>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#9E2A1A" }}>
                Reset learned voice samples?
              </p>
              <p className="mt-0.5" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.55)" }}>
                Clears learned samples and cadence notes. Manual samples stay.
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmScope(null)}
                  disabled={busyScope === "voice"}
                  className="cursor-pointer flex-1 rounded-full text-xs font-medium"
                  style={{
                    minHeight: 44,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "#FDFAF5",
                    color: "#1A1208",
                    fontFamily: "'DM Sans', sans-serif",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyScope === "voice"}
                  onClick={() => void handleResetVoice()}
                  className="cursor-pointer flex-1 rounded-full text-xs font-semibold text-white"
                  style={{
                    minHeight: 44,
                    border: "none",
                    backgroundColor: "#B3261E",
                    color: "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    opacity: busyScope === "voice" ? 0.7 : 1,
                  }}
                >
                  {busyScope === "voice" ? "Resetting…" : "Reset"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (canResetVoice) setConfirmScope("voice");
              }}
              disabled={!canResetVoice}
              className="w-full flex items-center gap-3 text-left px-4 py-3.5"
              style={{
                borderBottom: "1px solid rgba(26,18,8,0.06)",
                background: "none",
                borderTop: "none",
                borderLeft: "none",
                borderRight: "none",
                opacity: canResetVoice ? 1 : 0.45,
                cursor: canResetVoice ? "pointer" : "not-allowed",
              }}
            >
              <Mic size={17} color="#B3261E" className="shrink-0" />
              <span className="flex-1 min-w-0">
                <span className="block" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#B3261E" }}>
                  Reset learned voice samples
                </span>
                <span className="block mt-0.5" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "rgba(26,18,8,0.55)" }}>
                  Clears learned samples and cadence notes. Manual samples stay.
                </span>
              </span>
            </button>
          )}

          {confirmScope === "memory" && canClearMemories ? (
            <div className="px-4 py-3.5" style={{ borderBottom: "1px solid rgba(26,18,8,0.06)", backgroundColor: "#FBECE6" }}>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#9E2A1A" }}>
                Clear all {appSettings.memoryCount} memories?
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmScope(null)}
                  disabled={busyScope === "memory"}
                  className="cursor-pointer flex-1 rounded-full text-xs font-medium"
                  style={{
                    minHeight: 44,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "#FDFAF5",
                    color: "#1A1208",
                    fontFamily: "'DM Sans', sans-serif",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyScope === "memory"}
                  onClick={() => void handleClearMemories()}
                  className="cursor-pointer flex-1 rounded-full text-xs font-semibold text-white"
                  style={{
                    minHeight: 44,
                    border: "none",
                    backgroundColor: "#B3261E",
                    color: "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    opacity: busyScope === "memory" ? 0.7 : 1,
                  }}
                >
                  {busyScope === "memory" ? "Clearing…" : "Clear"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (canClearMemories) setConfirmScope("memory");
              }}
              disabled={!canClearMemories}
              className="w-full flex items-center gap-3 text-left px-4 py-3.5"
              style={{
                borderBottom: "1px solid rgba(26,18,8,0.06)",
                background: "none",
                borderTop: "none",
                borderLeft: "none",
                borderRight: "none",
                opacity: canClearMemories ? 1 : 0.45,
                cursor: canClearMemories ? "pointer" : "not-allowed",
              }}
            >
              <MessageSquareOff size={17} color="#B3261E" className="shrink-0" />
              <span className="flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#B3261E" }}>
                Clear all saved memories
              </span>
            </button>
          )}

          {confirmScope === "chats" && canDeleteAllChats ? (
            <div className="px-4 py-3.5" style={{ backgroundColor: "#FBECE6" }}>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#9E2A1A" }}>
                Delete all {appSettings.threadCount} saved chats?
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmScope(null)}
                  disabled={busyScope === "chats"}
                  className="cursor-pointer flex-1 rounded-full text-xs font-medium"
                  style={{
                    minHeight: 44,
                    border: "1px solid #E8E0D4",
                    backgroundColor: "#FDFAF5",
                    color: "#1A1208",
                    fontFamily: "'DM Sans', sans-serif",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyScope === "chats"}
                  onClick={() => void handleDeleteAllChats()}
                  className="cursor-pointer flex-1 rounded-full text-xs font-semibold text-white"
                  style={{
                    minHeight: 44,
                    border: "none",
                    backgroundColor: "#B3261E",
                    color: "#FFFFFF",
                    fontFamily: "'DM Sans', sans-serif",
                    opacity: busyScope === "chats" ? 0.7 : 1,
                  }}
                >
                  {busyScope === "chats" ? "Deleting…" : "Delete all"}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (canDeleteAllChats) setConfirmScope("chats");
              }}
              disabled={!canDeleteAllChats}
              className="w-full flex items-center gap-3 text-left px-4 py-3.5"
              style={{
                background: "none",
                border: "none",
                opacity: canDeleteAllChats ? 1 : 0.45,
                cursor: canDeleteAllChats ? "pointer" : "not-allowed",
              }}
            >
              <Trash2 size={17} color="#B3261E" className="shrink-0" />
              <span className="flex-1" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#B3261E" }}>
                Delete all saved chats
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
