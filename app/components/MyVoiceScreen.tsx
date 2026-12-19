import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ImagePlus,
  Loader2,
  MessageSquareText,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useAppContext } from "../app-context";
import { useToast } from "./ui/Toast";
import { optimizeImageFile } from "../utils/imageOptimize";
import { clearVoiceSamples, learnVoiceSamples, removeVoiceSample } from "../../services/chatApi";
import { THEME, SURFACE_CARD } from "../constants/theme";
import type { UserStyleProfile } from "../../types";

const MAX_SEED_SCREENSHOTS = 5;

const TRAIT_OPTIONS: Array<{
  key: keyof Pick<UserStyleProfile, "averageLength" | "capitalization" | "punctuation" | "emojiUsage" | "preferredTone">;
  label: string;
  choices: Array<{ value: string; label: string }>;
}> = [
  {
    key: "averageLength",
    label: "Length",
    choices: [
      { value: "short", label: "Short" },
      { value: "medium", label: "Medium" },
      { value: "long", label: "Long" },
    ],
  },
  {
    key: "capitalization",
    label: "Caps",
    choices: [
      { value: "lowercase", label: "lowercase" },
      { value: "mixed", label: "Mixed" },
      { value: "normal", label: "Normal" },
    ],
  },
  {
    key: "punctuation",
    label: "Punctuation",
    choices: [
      { value: "none", label: "None" },
      { value: "minimal", label: "Minimal" },
      { value: "full", label: "Full" },
    ],
  },
  {
    key: "emojiUsage",
    label: "Emojis",
    choices: [
      { value: "none", label: "None" },
      { value: "minimal", label: "Rare" },
      { value: "moderate", label: "Some" },
      { value: "heavy", label: "Lots" },
    ],
  },
  {
    key: "preferredTone",
    label: "Default vibe",
    choices: [
      { value: "chill", label: "Chill" },
      { value: "playful", label: "Playful" },
      { value: "direct", label: "Direct" },
      { value: "sweet", label: "Warm" },
    ],
  },
];

function emptyProfile(): UserStyleProfile {
  return {
    emojiUsage: "minimal",
    capitalization: "lowercase",
    punctuation: "minimal",
    averageLength: "short",
    slangLevel: "casual",
    signaturePatterns: [],
    preferredTone: "chill",
    cadenceNotes: "",
    learnedSamples: [],
    sampleCount: 0,
  };
}

export function MyVoiceScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const {
    userProfile,
    appSettings,
    saveUserProfile,
    applyLearnedProfile,
    resetLearnedVoiceSamples,
  } = useAppContext();

  const profile = userProfile ?? emptyProfile();
  const learnedSamples = Array.isArray(profile.learnedSamples) ? profile.learnedSamples : [];

  const [cadenceDraft, setCadenceDraft] = useState(profile.cadenceNotes || "");
  const [savingTrait, setSavingTrait] = useState<string | null>(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [seedText, setSeedText] = useState("");
  const [seedImages, setSeedImages] = useState<Array<{ preview: string; data: string; mimeType: string }>>([]);
  const [seeding, setSeeding] = useState(false);
  const [removingSample, setRemovingSample] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setCadenceDraft(profile.cadenceNotes || "");
  }, [profile.cadenceNotes]);

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === "number" && idx > 0) navigate(-1);
    else navigate("/settings", { replace: true });
  };

  const updateTrait = async (key: keyof UserStyleProfile, value: string) => {
    if (savingTrait) return;
    setSavingTrait(String(key));
    try {
      await saveUserProfile({ ...profile, [key]: value });
      toast("Voice updated", "success");
    } catch {
      toast("Couldn’t save voice setting. Try again.", "error");
    } finally {
      setSavingTrait(null);
    }
  };

  const saveCadence = async () => {
    const trimmed = cadenceDraft.trim().slice(0, 420);
    if (trimmed === (profile.cadenceNotes || "").trim()) return;
    setSavingNotes(true);
    try {
      await saveUserProfile({ ...profile, cadenceNotes: trimmed });
      toast("Style note saved", "success");
    } catch {
      toast("Couldn’t save style note. Try again.", "error");
    } finally {
      setSavingNotes(false);
    }
  };

  const handlePickSeedImages = async (files: FileList | null) => {
    if (!files?.length) return;
    const picked = Array.from(files).slice(0, Math.max(0, MAX_SEED_SCREENSHOTS - seedImages.length));
    const next: Array<{ preview: string; data: string; mimeType: string }> = [];
    for (const file of picked) {
      try {
        const opt = await optimizeImageFile(file);
        next.push({ preview: opt.preview, data: opt.data, mimeType: opt.mimeType });
      } catch { /* skip unreadable */ }
    }
    if (next.length) setSeedImages((prev) => [...prev, ...next].slice(0, MAX_SEED_SCREENSHOTS));
  };

  const handleSeedSubmit = async () => {
    const lines = seedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 4);
    if (!lines.length && !seedImages.length) {
      toast("Paste a few real messages or pick chat screenshots first.", "info");
      return;
    }
    setSeeding(true);
    try {
      const res = await learnVoiceSamples({
        ...(lines.length ? { sampleTexts: lines } : {}),
        ...(seedImages.length ? { images: seedImages.map(({ data, mimeType }) => ({ data, mimeType })) } : {}),
      });
      if (res.profile) {
        applyLearnedProfile({ ...profile, ...res.profile });
      }
      setSeedText("");
      setSeedImages([]);
      setSeedOpen(false);
      toast(res.newMessages ? `Learned from ${res.newMessages} new text${res.newMessages === 1 ? "" : "s"}` : "Voice profile refreshed", "success");
    } catch {
      toast("Couldn’t analyze those samples. Try again.", "error");
    } finally {
      setSeeding(false);
    }
  };

  const handleRemoveSample = async (sample: string) => {
    if (removingSample) return;
    setRemovingSample(sample);
    try {
      const res = await removeVoiceSample(sample);
      applyLearnedProfile({
        ...profile,
        learnedSamples: res.learnedSamples,
        sampleCount: res.sampleCount,
      });
      toast("Sample removed", "success");
    } catch {
      toast("Couldn’t remove sample. Try again.", "error");
    } finally {
      setRemovingSample(null);
    }
  };

  const handleClearLearned = async () => {
    setClearingAll(true);
    try {
      await clearVoiceSamples();
      resetLearnedVoiceSamples();
      setConfirmClear(false);
      toast("Learned voice samples cleared", "success");
    } catch {
      toast("Couldn’t clear voice samples. Try again.", "error");
    } finally {
      setClearingAll(false);
    }
  };

  const cadenceDirty = cadenceDraft.trim() !== (profile.cadenceNotes || "").trim();

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: THEME.bg,
        paddingBottom: "calc(24px + env(safe-area-inset-bottom))",
      }}
    >
      <div
        className="px-3 sm:px-4 max-w-[520px] mx-auto"
        style={{ paddingTop: "calc(10px + env(safe-area-inset-top))" }}
      >
        <header className="flex items-center gap-2.5 mb-3">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back"
            className="cursor-pointer flex items-center justify-center rounded-xl transition-colors hover:bg-[#EDE4D7]"
            style={{ width: 34, height: 34, border: "none", background: "transparent", color: THEME.ink }}
          >
            <ChevronLeft size={19} strokeWidth={2.2} />
          </button>
          <div className="min-w-0 flex-1">
            <h1
              style={{
                fontFamily: THEME.fontSerif,
                fontSize: 24,
                fontWeight: 700,
                fontStyle: "italic",
                color: THEME.ink,
                lineHeight: 1.1,
                margin: 0,
              }}
            >
              My Voice
            </h1>
            <p
              style={{
                fontFamily: THEME.fontSans,
                fontSize: 12,
                color: THEME.inkMuted,
                margin: "2px 0 0",
              }}
            >
              Evolves automatically as you chat with Kai and send replies
            </p>
          </div>
        </header>

        {/* Live passive learning status */}
        <section style={{ ...SURFACE_CARD, padding: "12px 13px" }} className="mb-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="shrink-0 flex items-center justify-center rounded-lg"
                style={{ width: 28, height: 28, backgroundColor: THEME.surfaceTint, color: THEME.accent }}
              >
                <Sparkles size={14} strokeWidth={2.2} />
              </span>
              <div className="min-w-0">
                <p style={{ fontFamily: THEME.fontSans, fontSize: 13.5, fontWeight: 600, color: THEME.ink, margin: 0 }}>
                  {appSettings.autoLearnVoice ? "Learning quietly in the background" : "Auto-learning paused"}
                </p>
                <p style={{ fontFamily: THEME.fontSans, fontSize: 12, color: THEME.inkMuted, margin: "1px 0 0" }}>
                  {learnedSamples.length > 0
                    ? `${learnedSamples.length} real message${learnedSamples.length === 1 ? "" : "s"} captured from your chats & sent replies`
                    : "Keep chatting with Kai — your rhythm updates automatically, no quiz needed."}
                </p>
              </div>
            </div>
            {!appSettings.autoLearnVoice && (
              <button
                type="button"
                onClick={() => navigate("/settings")}
                className="cursor-pointer shrink-0 rounded-lg px-2.5 h-7"
                style={{
                  border: "none",
                  backgroundColor: THEME.surfaceTint,
                  color: THEME.accentText,
                  fontFamily: THEME.fontSans,
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                Turn on
              </button>
            )}
          </div>
        </section>

        {/* Editable cadence note */}
        <section style={{ ...SURFACE_CARD, padding: "12px 13px" }} className="mb-3">
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor="voice-cadence-note"
              style={{
                fontFamily: THEME.fontSans,
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color: THEME.inkMuted,
              }}
            >
              How Kai reads your cadence
            </label>
            {cadenceDirty && (
              <button
                type="button"
                disabled={savingNotes}
                onClick={() => void saveCadence()}
                className="cursor-pointer inline-flex items-center gap-1 rounded-lg px-2.5 h-7"
                style={{
                  border: "none",
                  backgroundColor: THEME.accent,
                  color: "#fff",
                  fontFamily: THEME.fontSans,
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                {savingNotes ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} strokeWidth={2.5} />}
                Save
              </button>
            )}
          </div>
          <textarea
            id="voice-cadence-note"
            value={cadenceDraft}
            onChange={(e) => setCadenceDraft(e.target.value)}
            rows={3}
            maxLength={420}
            placeholder="Kai will summarize your texting rhythm here automatically once you've chatted a bit — or write your own cue (e.g. dry, lowercase, short fragments, rarely uses emojis)."
            className="w-full rounded-[10px] px-2.5 py-2 outline-none resize-none focus:shadow-[0_0_0_1.5px_rgba(168,64,28,0.4)]"
            style={{
              backgroundColor: THEME.bg,
              border: "none",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
              fontFamily: THEME.fontSans,
              fontSize: 13.5,
              lineHeight: 1.48,
              color: THEME.ink,
            }}
          />
        </section>

        {/* Quick trait overrides */}
        <section style={{ ...SURFACE_CARD, padding: "12px 13px" }} className="mb-3">
          <p
            style={{
              fontFamily: THEME.fontSans,
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
              color: THEME.inkMuted,
              margin: "0 0 10px",
            }}
          >
            Texting habits
          </p>
          <div className="flex flex-col gap-2.5">
            {TRAIT_OPTIONS.map((group) => {
              const current = String(profile[group.key] || "");
              return (
                <div key={group.key} className="flex items-center justify-between gap-2">
                  <span style={{ fontFamily: THEME.fontSans, fontSize: 13, fontWeight: 500, color: THEME.inkSecondary }}>
                    {group.label}
                  </span>
                  <div className="flex items-center gap-1 flex-wrap justify-end">
                    {group.choices.map((c) => {
                      const active = current === c.value;
                      return (
                        <button
                          key={c.value}
                          type="button"
                          disabled={savingTrait !== null}
                          onClick={() => void updateTrait(group.key, c.value)}
                          className="cursor-pointer transition-colors active:scale-[0.97]"
                          style={{
                            height: 26,
                            padding: "0 9px",
                            borderRadius: 7,
                            border: "none",
                            backgroundColor: active ? THEME.ink : THEME.bg,
                            color: active ? THEME.surface : THEME.inkSecondary,
                            fontFamily: THEME.fontSans,
                            fontSize: 11.5,
                            fontWeight: active ? 600 : 500,
                          }}
                        >
                          {c.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Optional seed drawer — real texts or screenshots */}
        <section style={{ ...SURFACE_CARD, overflow: "hidden" }} className="mb-3">
          <button
            type="button"
            onClick={() => setSeedOpen((v) => !v)}
            className="w-full cursor-pointer flex items-center justify-between px-3.5 py-3 text-left transition-colors hover:bg-[#FBF6EE]"
            style={{ border: "none", background: "transparent" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <MessageSquareText size={15} strokeWidth={2} color={THEME.accent} />
              <div className="min-w-0">
                <p style={{ fontFamily: THEME.fontSans, fontSize: 13.5, fontWeight: 600, color: THEME.ink, margin: 0 }}>
                  Add real texts (optional)
                </p>
                <p style={{ fontFamily: THEME.fontSans, fontSize: 12, color: THEME.inkMuted, margin: 0 }}>
                  Paste messages you’ve sent or drop screenshots to speed up learning
                </p>
              </div>
            </div>
            {seedOpen ? <ChevronUp size={16} color={THEME.inkMuted} /> : <ChevronDown size={16} color={THEME.inkMuted} />}
          </button>

          {seedOpen && (
            <div className="px-3.5 pb-3.5 pt-1" style={{ borderTop: THEME.divider }}>
              <textarea
                value={seedText}
                onChange={(e) => setSeedText(e.target.value)}
                rows={4}
                placeholder={"Paste a few real messages you've sent, one per line…\ne.g.\nlol wait really?\nim down whenever\nhmm let me check and tell u"}
                className="w-full rounded-[10px] px-2.5 py-2 outline-none resize-none mb-2"
                style={{
                  backgroundColor: THEME.bg,
                  border: "none",
                  boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
                  fontFamily: THEME.fontSans,
                  fontSize: 13,
                  lineHeight: 1.45,
                  color: THEME.ink,
                }}
              />
              {seedImages.length > 0 && (
                <div className="flex gap-1.5 overflow-x-auto pb-2">
                  {seedImages.map((img, i) => (
                    <div key={i} className="relative shrink-0">
                      <img
                        src={img.preview}
                        alt={`Sample screenshot ${i + 1}`}
                        style={{ width: 52, height: 64, borderRadius: 8, objectFit: "cover", boxShadow: THEME.cardShadow }}
                      />
                      <button
                        type="button"
                        aria-label={`Remove screenshot ${i + 1}`}
                        onClick={() => setSeedImages((prev) => prev.filter((_, idx) => idx !== i))}
                        className="cursor-pointer absolute -top-1.5 -right-1.5 flex items-center justify-center rounded-full"
                        style={{ width: 18, height: 18, border: "none", backgroundColor: THEME.ink, color: "#fff" }}
                      >
                        <X size={10} strokeWidth={2.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    void handlePickSeedImages(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={seeding || seedImages.length >= MAX_SEED_SCREENSHOTS}
                  onClick={() => fileRef.current?.click()}
                  className="cursor-pointer inline-flex items-center gap-1.5 rounded-[9px] px-3 h-8"
                  style={{
                    border: "1px solid rgba(26,18,8,0.12)",
                    backgroundColor: "transparent",
                    color: THEME.ink,
                    fontFamily: THEME.fontSans,
                    fontSize: 12.5,
                    fontWeight: 500,
                  }}
                >
                  <ImagePlus size={14} /> Screenshots ({seedImages.length}/{MAX_SEED_SCREENSHOTS})
                </button>
                <button
                  type="button"
                  disabled={seeding || (!seedText.trim() && !seedImages.length)}
                  onClick={() => void handleSeedSubmit()}
                  className="cursor-pointer inline-flex items-center gap-1.5 rounded-[9px] px-3.5 h-8 disabled:opacity-45"
                  style={{
                    border: "none",
                    backgroundColor: THEME.accent,
                    color: "#fff",
                    fontFamily: THEME.fontSans,
                    fontSize: 12.5,
                    fontWeight: 600,
                  }}
                >
                  {seeding ? <Loader2 size={13} className="animate-spin" /> : null}
                  {seeding ? "Learning…" : "Update voice"}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Learned samples list (prunable in 1 tap) */}
        {learnedSamples.length > 0 && (
          <section style={{ ...SURFACE_CARD, padding: "12px 13px" }}>
            <div className="flex items-center justify-between mb-2">
              <span
                style={{
                  fontFamily: THEME.fontSans,
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: THEME.inkMuted,
                }}
              >
                Recent samples ({learnedSamples.length})
              </span>
              {!confirmClear ? (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="cursor-pointer inline-flex items-center gap-1 rounded-md px-2 h-6 hover:bg-[#FCECE8]"
                  style={{
                    border: "none",
                    background: "transparent",
                    color: THEME.accentText,
                    fontFamily: THEME.fontSans,
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                >
                  <Trash2 size={11} /> Clear all
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={clearingAll}
                    onClick={() => void handleClearLearned()}
                    className="cursor-pointer rounded-md px-2.5 h-6"
                    style={{ border: "none", backgroundColor: THEME.accent, color: "#fff", fontSize: 11.5, fontWeight: 600 }}
                  >
                    {clearingAll ? "Clearing…" : "Confirm"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="cursor-pointer rounded-md px-2 h-6"
                    style={{ border: "none", backgroundColor: THEME.bg, color: THEME.inkSecondary, fontSize: 11.5, fontWeight: 500 }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {learnedSamples.slice(-20).reverse().map((sample) => (
                <span
                  key={sample}
                  className="inline-flex items-center gap-1.5 max-w-full rounded-lg px-2.5 py-1"
                  style={{
                    backgroundColor: THEME.bg,
                    fontFamily: THEME.fontSans,
                    fontSize: 12.5,
                    color: THEME.ink,
                  }}
                >
                  <span className="truncate max-w-[260px]">{sample}</span>
                  <button
                    type="button"
                    aria-label={`Remove sample ${sample}`}
                    disabled={removingSample === sample}
                    onClick={() => void handleRemoveSample(sample)}
                    className="cursor-pointer shrink-0 flex items-center justify-center rounded-full hover:bg-black/10"
                    style={{ width: 16, height: 16, border: "none", background: "transparent", color: THEME.inkMuted, padding: 0 }}
                  >
                    <X size={10} strokeWidth={2.3} />
                  </button>
                </span>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
