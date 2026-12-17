import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  CornerDownRight,
  Image,
  Link2,
  MessageSquare,
  Search,
  SlidersHorizontal,
  MessageSquareText,
  Timer,
  Trash2,
  X,
  Zap,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { R2Image } from "./ui/R2Image";
import { FriendSummaryCard } from "./quick/FriendSummaryCard";
import { GrainOverlay } from "./GrainOverlay";
import { useToast } from "./ui/Toast";
import { haptics } from "../utils/haptics";
import { TONE_ORDER, TONE_LABELS, getActionLabel } from "../utils/quickLogic";
import { useAppContext } from "../app-context";
import {
  deleteSession,
  deleteTherapistSession,
  flushPendingSessions,
  getSessions,
  getTherapistSessions,
  Session,
  SessionResult,
} from "../../services/dbService";
import { formatShortDate, formatTimeAgo, parseDbDate } from "../utils/formatTime";

const MODE_FILTERS = ["Quick Mode", "Practice", "Therapist", "Session"] as const;
type ModeFilter = "All" | (typeof MODE_FILTERS)[number];
type ModeLabel = (typeof MODE_FILTERS)[number];

/** Resolve a stable human mode label, inferring from payload shape for legacy rows. */
const getSessionMode = (session: Session): ModeLabel => {
  const raw = typeof session.mode === "string" ? session.mode.trim().toLowerCase() : "";
  if (raw === "quick" || raw === "quick mode") return "Quick Mode";
  if (raw === "simulator" || raw === "practice" || raw === "practice mode") return "Practice";
  if (raw === "therapist" || raw === "therapy") return "Therapist";

  const parsed = session.parsedResult;
  if (parsed) {
    const parsedAny = parsed as any;
    if (parsed.therapist) return "Therapist";
    if (parsed.request || parsed.response || parsed.vibeCheck || parsed.suggestions) return "Quick Mode";
    if (Array.isArray(parsed.history) || parsed.analysis || parsedAny.persona) return "Practice";
  }
  return "Session";
};

const PENDING_SESSIONS_KEY = "rizzbot_pending_sessions";
const QUICK_SCREENSHOT_PLACEHOLDER = "Analyze the conversation screenshot";

const SURFACE_CARD: React.CSSProperties = {
  backgroundColor: "#FDFAF5",
  borderRadius: 16,
  border: "1px solid rgba(26,18,8,0.09)",
};

const DIVIDER_STYLE: React.CSSProperties = {
  height: 1,
  backgroundColor: "rgba(26,18,8,0.07)",
  margin: "12px 0",
};

const BODY_TEXT_STYLE: React.CSSProperties = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  color: "#1A1208",
  lineHeight: 1.55,
};

const MUTED_BODY_STYLE: React.CSSProperties = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 13.5,
  color: "rgba(26,18,8,0.72)",
  lineHeight: 1.55,
};

const SECTION_LABEL_STYLE: React.CSSProperties = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 11.5,
  fontWeight: 600,
  letterSpacing: "0.02em",
  color: "rgba(26,18,8,0.52)",
};

const getSessionKey = (session: Session): string => {
  if (session.mode === "therapist") {
    const interactionId = typeof session.interaction_id === "string" ? session.interaction_id.trim() : "";
    return interactionId ? `t-${interactionId}` : `t-${session.id || 0}-${session.created_at || ""}`;
  }
  return `s-${session.id}`;
};

const getSessionHeadline = (session: Session): string =>
  session.headline || session.parsedResult?.headline || session.persona_name || "Conversation analysis";

const isSessionDeletable = (session: Session): boolean => {
  if (session.mode === "therapist") {
    const interactionId = typeof session.interaction_id === "string" ? session.interaction_id.trim() : "";
    return interactionId.length > 0 && interactionId !== "0";
  }
  return Number.isFinite(session.id) && session.id > 0;
};

const sortSessionsNewestFirst = (list: Session[]): Session[] =>
  [...list].sort((a, b) => parseDbDate(b.created_at).getTime() - parseDbDate(a.created_at).getTime());

const mergeSessions = (existing: Session[], incoming: Session[]): Session[] => {
  const seen = new Set(existing.map(getSessionKey));
  const merged = [...existing];
  for (const session of incoming) {
    const key = getSessionKey(session);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(session);
  }
  return sortSessionsNewestFirst(merged);
};

const readPendingSessionCount = (uid?: string | null): number => {
  if (!uid) return 0;
  try {
    const raw = localStorage.getItem(PENDING_SESSIONS_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return 0;
    return parsed.filter((item) => item && item.firebaseUid === uid).length;
  } catch {
    return 0;
  }
};

type DeleteDialogMeta = {
  key: string;
  id: number;
  mode?: string;
  interactionId?: string;
  headline: string;
};

type RiskTone = {
  accent: string;
  text: string;
  tint: string;
  border: string;
  label: string;
};

const getRiskTone = (risk: number): RiskTone => {
  if (risk > 65) {
    return {
      accent: "#C8522A",
      text: "#A8401C",
      tint: "rgba(200,82,42,0.11)",
      border: "rgba(200,82,42,0.24)",
      label: "High",
    };
  }
  if (risk > 35) {
    return {
      accent: "#D4A853",
      text: "#8A6418",
      tint: "rgba(212,168,83,0.17)",
      border: "rgba(212,168,83,0.32)",
      label: "Medium",
    };
  }
  return {
    accent: "#7A9E7E",
    text: "#58745A",
    tint: "rgba(122,158,126,0.14)",
    border: "rgba(122,158,126,0.26)",
    label: "Low",
  };
};

const formatDate = (isoDate?: string | null) => formatShortDate(isoDate);

const formatAgo = (isoDate?: string | null) => formatTimeAgo(isoDate);

const getRisk = (session: Session) =>
  typeof session.ghost_risk === "number"
    ? session.ghost_risk
    : session.parsedResult?.analysis?.ghostRisk || session.parsedResult?.ghostRisk || 0;

const getScreenshots = (session: Session): string[] => {
  const clean = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
  const fromRequest = clean(session.parsedResult?.request?.screenshots);
  const fromResult = clean(session.parsedResult?.screenshots);
  return fromRequest.length ? fromRequest : fromResult;
};

const friendlyModelName = (model?: string): string | null => {
  if (!model) return null;
  if (model.includes("muse-ember")) return "Muse Ember 1.1";
  if (model.includes("deepseek")) return "DeepSeek 4.1";
  if (model.includes("muse-spark")) return "Spark (legacy)";
  if (model.includes("hy4")) return "Hy4 (legacy)";
  if (model.includes("gemini")) return "Gemini (legacy)";
  return model;
};

const SEARCH_SKIP_KEYS = new Set(["screenshots", "screenshot", "image", "images", "media", "photo", "photos", "base64", "imageData", "dataUrl", "mimeType"]);

const collectSearchText = (parts: string[], value: unknown, depth = 0): void => {
  if (value == null || depth > 6) return;
  if (typeof value === "string") {
    const text = value.trim();
    if (text) parts.push(text);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") return;
  if (Array.isArray(value)) {
    for (const item of value) collectSearchText(parts, item, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (SEARCH_SKIP_KEYS.has(lowerKey) || lowerKey.includes("screenshot") || lowerKey.includes("image") || lowerKey.includes("media")) {
        continue;
      }
      collectSearchText(parts, child, depth + 1);
    }
  }
};

/** One lowercase haystack per session covering mode label, headline, drafts, advice, practice + therapy content. */
const getSessionSearchText = (session: Session): string => {
  const parts: string[] = [getSessionMode(session)];
  if (typeof session.mode === "string" && session.mode.trim()) parts.push(session.mode);
  if (session.headline) parts.push(session.headline);
  if (session.persona_name) parts.push(session.persona_name);
  if (session.parsedResult?.headline) parts.push(session.parsedResult.headline);
  if (session.parsedResult) collectSearchText(parts, session.parsedResult);
  return parts.join(" \n ").toLowerCase();
};

type LegacyTherapistRow = {
  id?: number;
  interaction_id?: string;
  messages?: unknown;
  clinical_notes?: unknown;
  summary?: string;
  created_at?: string;
  updated_at?: string;
};

/** Normalize legacy Therapist rows into the Session shape so they render in the same list. */
const normalizeLegacyTherapistSession = (ts: LegacyTherapistRow): Session => {
  const notes = (ts.clinical_notes as any) || {};
  const rawMessages = Array.isArray(ts.messages)
    ? ts.messages
    : typeof ts.messages === "string"
      ? (() => {
          try {
            const parsed = JSON.parse(ts.messages);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];
  const messages = rawMessages
    .filter((m: any) => m && typeof m.content === "string" && m.content.trim())
    .map((m: any) => ({
      role: (m.role === "therapist" || m.role === "assistant" ? "therapist" : "user") as "therapist" | "user",
      content: m.content.trim(),
      timestamp: typeof m.timestamp === "number" ? m.timestamp : undefined,
    }));
  const summaryText =
    typeof ts.summary === "string" && ts.summary.trim()
      ? ts.summary.trim()
      : typeof notes.summary === "string" && notes.summary.trim()
        ? notes.summary.trim()
        : undefined;
  const themes = Array.isArray(notes.keyThemes)
    ? notes.keyThemes
        .filter((theme: any) => typeof theme === "string" && theme.trim())
        .map((theme: string) => theme.trim())
    : [];
  const userMsgs = messages
    .filter((m) => m.role === "user")
    .map((m) => ({ draft: m.content, result: { predictedReply: "" } }));
  const interactionId = typeof ts.interaction_id === "string" ? ts.interaction_id.trim() : "";
  const headline =
    (summaryText ? summaryText.split(". ")[0] : undefined) ||
    (themes.length ? themes[0] : undefined) ||
    (notes.emotionalState ? `Therapist session — ${notes.emotionalState}` : undefined) ||
    "Therapist session";
  return {
    id: typeof ts.id === "number" ? ts.id : 0,
    mode: "therapist",
    interaction_id: interactionId,
    created_at: ts.created_at || ts.updated_at || "",
    headline,
    result: JSON.stringify({ history: userMsgs }),
    parsedResult: {
      history: userMsgs,
      therapist: {
        messages,
        themes,
        summary: summaryText,
        emotionalState:
          typeof notes.emotionalState === "string" && notes.emotionalState.trim()
            ? notes.emotionalState.trim()
            : undefined,
        relationshipDynamic:
          typeof notes.relationshipDynamic === "string" && notes.relationshipDynamic.trim()
            ? notes.relationshipDynamic.trim()
            : undefined,
        attachmentStyle:
          typeof notes.attachmentStyle === "string" && notes.attachmentStyle.trim()
            ? notes.attachmentStyle.trim()
            : undefined,
        customNotes:
          typeof notes.customNotes === "string" && notes.customNotes.trim()
            ? notes.customNotes.trim()
            : undefined,
      },
    },
  };
};

function SessionDetail({ session, onBack }: { session: Session; onBack: () => void }) {
  const { toast } = useToast();
  const parsed = session.parsedResult || {};
  const mode = getSessionMode(session);
  const isQuick = mode === "Quick Mode";
  const isTherapist = mode === "Therapist";
  const screenshots = getScreenshots(session);
  const vibeCheck = parsed.vibeCheck || parsed.response?.vibeCheck;
  const suggestions = parsed.suggestions || parsed.response?.suggestions;
  const response = parsed.response as SessionResult["response"] | undefined;
  const history = parsed.history || [];
  const analysis = parsed.analysis;
  const risk = getRisk(session);
  const showRisk = !isTherapist && risk > 0;
  const riskTone = getRiskTone(risk);

  const parsedAny = parsed as any;
  const therapy = parsed.therapist;
  const therapyMessages = Array.isArray(therapy?.messages) ? therapy.messages : [];
  const therapyThemes = Array.isArray(therapy?.themes) ? therapy.themes : [];
  const therapySummary = typeof therapy?.summary === "string" ? therapy.summary.trim() : "";
  const therapyHasNotes = Boolean(
    therapyThemes.length > 0 ||
    therapy?.emotionalState ||
    therapy?.relationshipDynamic ||
    (therapy?.attachmentStyle && therapy.attachmentStyle !== "unknown") ||
    therapy?.customNotes
  );
  const therapyHasDetails = Boolean(therapySummary || therapyHasNotes || therapyMessages.length > 0);

  const requestGoal = typeof parsed.request?.goal === "string" ? parsed.request.goal.trim() : "";
  const rawTheirMessage = typeof parsed.request?.theirMessage === "string" ? parsed.request.theirMessage.trim() : "";
  const isPlaceholderMessage = rawTheirMessage === QUICK_SCREENSHOT_PLACEHOLDER;
  const messageIsGoalNote =
    !requestGoal &&
    screenshots.length > 0 &&
    Boolean(rawTheirMessage) &&
    !isPlaceholderMessage;
  const goalNote = requestGoal || (messageIsGoalNote ? rawTheirMessage : "");
  const plainTheirMessage = isPlaceholderMessage
    ? ""
    : requestGoal
      ? rawTheirMessage && rawTheirMessage !== requestGoal
        ? rawTheirMessage
        : ""
      : messageIsGoalNote
        ? ""
        : rawTheirMessage;

  const [activeTone, setActiveTone] = useState<string>(() => {
    const firstAvailable = TONE_ORDER.find((t) => {
      const list = (parsed.suggestions || parsed.response?.suggestions)?.[t];
      return Array.isArray(list) && list.length > 0;
    });
    return firstAvailable || "smooth";
  });
  const [toneCursor, setToneCursor] = useState<Record<string, number>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const optionsForTone = (tone: string): any[] => {
    let list = suggestions?.[tone];
    if ((!Array.isArray(list) || list.length === 0) && tone === "bold") list = suggestions?.roast;
    if ((!Array.isArray(list) || list.length === 0) && tone === "real") list = suggestions?.authentic;
    if ((!Array.isArray(list) || list.length === 0) && tone === "playful") list = suggestions?.witty;
    return Array.isArray(list) ? list.filter((o: any) => o && Array.isArray(o.replies) && o.replies.length > 0) : [];
  };

  const activeOptions = optionsForTone(activeTone);
  const cursor = toneCursor[activeTone] ?? 0;
  const selectedOption = activeOptions.length ? activeOptions[cursor % activeOptions.length] : null;
  const activeScreenshot = lightboxIndex !== null ? screenshots[lightboxIndex] ?? null : null;

  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightboxIndex(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lightboxIndex]);

  const handleCopy = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast("Could not copy", "error");
      return;
    }
    setCopiedKey(key);
    haptics.success();
    toast("Copied to clipboard", "success");
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
  };

  const nextMove = (response?.recommendedAction || parsedAny.recommendedAction) as string | undefined;
  const timing = response?.timingRecommendation || parsedAny.timingRecommendation;
  const interestSignal = response?.interestSignal ?? parsedAny.interestSignal;
  const waitReason = response?.wait ?? suggestions?.wait ?? parsedAny.wait;
  const proTip = response?.proTip || parsedAny.proTip;
  const unreplied = response?.extractedUnrepliedMessages || parsedAny.extractedUnrepliedMessages;
  const conversationContext = response?.conversationContext || parsedAny.conversationContext;
  const draftAnalysis = response?.draftAnalysis || parsedAny.draftAnalysis;
  const detectedMeta = response?.detectedMeta || parsedAny.detectedMeta;
  const yourDraft = parsed.request?.yourDraft || parsedAny.yourDraft;

  const proTipText = typeof proTip === "string" ? proTip.trim() : "";
  const summaryText = String(
    (response as any)?.summary ||
    parsedAny.summary ||
    (response as any)?.tacticalSummary ||
    parsedAny.tacticalSummary ||
    ""
  ).trim();
  const hasV2Summary = Boolean(
    (response as any)?.summary ||
    (response as any)?.tacticalSummary ||
    parsedAny.summary ||
    parsedAny.tacticalSummary
  );
  // V2 stores the friend summary as both `summary` and `proTip`; show it once.
  const showProTip = Boolean(proTipText) && !hasV2Summary && proTipText !== summaryText;
  // Quick never shows a "Next move" card. Legacy normalizers default the action
  // to MATCH/WAIT, so only surface an explicit non-default legacy action for V1.
  const showNextMove = Boolean(nextMove) && !hasV2Summary && nextMove !== "MATCH" && nextMove !== "WAIT";

  const unrepliedList = Array.isArray(unreplied)
    ? unreplied.filter((msg: unknown): msg is string => typeof msg === "string" && msg.trim().length > 0)
    : [];
  const hasDetectedMeta = Boolean(
    detectedMeta && (
      (detectedMeta.platform && detectedMeta.platform !== "unknown") ||
      (detectedMeta.deliveryStatus && detectedMeta.deliveryStatus !== "unknown") ||
      detectedMeta.timestamp ||
      detectedMeta.groupName ||
      detectedMeta.isMessageRequest === true ||
      (Array.isArray(detectedMeta.reactions) && detectedMeta.reactions.length > 0)
    )
  );

  const ago = formatAgo(session.created_at);
  const savedLabel = ago
    ? ago === "Just now"
      ? "Saved just now"
      : `Saved ${ago}`
    : formatDate(session.created_at) !== "Unknown date"
      ? `Saved ${formatDate(session.created_at)}`
      : "Saved session";

  const chipBase: React.CSSProperties = {
    borderRadius: 999,
    padding: "3px 10px",
    fontSize: 11.5,
    fontFamily: "'DM Sans', sans-serif",
    fontWeight: 500,
  };
  const neutralChip: React.CSSProperties = {
    ...chipBase,
    backgroundColor: "#F5EFE6",
    border: "1px solid #E8E0D4",
    color: "rgba(26,18,8,0.65)",
  };

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(72px + env(safe-area-inset-bottom))" }}
    >
      <GrainOverlay />
      <div
        className="relative z-10 max-w-[430px] mx-auto"
        style={{ padding: "calc(16px + env(safe-area-inset-top)) clamp(16px, 5vw, 20px) 0" }}
      >
        <header className="flex items-center gap-3 mb-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to history"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}
          >
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <div className="min-w-0 flex-1">
            <h1
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 26,
                fontWeight: 700,
                lineHeight: 1.05,
                letterSpacing: "-0.02em",
                color: "#1A1208",
              }}
            >
              {isTherapist ? "Therapy session" : "Session Replay"}
            </h1>
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)", marginTop: 2 }}
            >
              {savedLabel}
            </p>
          </div>
        </header>

        <section style={{ ...SURFACE_CARD, overflow: "hidden" }}>
          <div className="flex">
            {showRisk && <div style={{ width: 4, backgroundColor: riskTone.accent, flexShrink: 0 }} />}
            <div className="min-w-0 flex-1" style={{ padding: "14px 16px" }}>
              <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
                {isTherapist ? (
                  <MessageSquare size={14} strokeWidth={2} color="#C8522A" />
                ) : (
                  <Zap size={14} strokeWidth={2} color="#C8522A" />
                )}
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#A8401C" }}>
                  {mode}
                </span>
              </div>
              <p
                style={{
                  fontFamily: "'Cormorant Garamond', Georgia, serif",
                  fontSize: 25,
                  fontStyle: "italic",
                  fontWeight: 500,
                  color: "#1A1208",
                  lineHeight: 1.12,
                  wordBreak: "break-word",
                }}
              >
                {getSessionHeadline(session)}
              </p>
              {(showRisk || session.persona_name) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2" style={{ marginTop: 10 }}>
                  {showRisk && (
                    <span
                      style={{
                        borderRadius: 999,
                        padding: "4px 10px",
                        backgroundColor: riskTone.tint,
                        color: riskTone.text,
                        border: `1px solid ${riskTone.border}`,
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 11,
                        fontWeight: 600,
                      }}
                    >
                      {riskTone.label} risk · {risk}%
                    </span>
                  )}
                  {session.persona_name && (
                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.58)" }}>
                      Persona: {session.persona_name}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {isTherapist && (
          <>
            {(therapySummary || therapyHasNotes) && (
              <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
                {therapySummary && (
                  <div>
                    <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Session summary</p>
                    <p style={{ ...BODY_TEXT_STYLE, whiteSpace: "pre-wrap" }}>{therapySummary}</p>
                  </div>
                )}
                {therapySummary && therapyHasNotes && <div style={DIVIDER_STYLE} />}
                {therapyHasNotes && (
                  <div>
                    <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Themes &amp; notes</p>
                    {therapyThemes.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-3">
                        {therapyThemes.map((theme, i) => (
                          <span
                            key={i}
                            style={{
                              ...neutralChip,
                              borderRadius: 999,
                              padding: "3px 10px",
                              fontSize: 11.5,
                              fontFamily: "'DM Sans', sans-serif",
                              color: "rgba(26,18,8,0.7)",
                            }}
                          >
                            {theme}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      {therapy?.emotionalState && (
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.72)", lineHeight: 1.5 }}>
                          <span style={{ color: "rgba(26,18,8,0.5)" }}>Emotional state: </span>
                          {therapy.emotionalState}
                        </p>
                      )}
                      {therapy?.relationshipDynamic && (
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.72)", lineHeight: 1.5 }}>
                          <span style={{ color: "rgba(26,18,8,0.5)" }}>Dynamic: </span>
                          {therapy.relationshipDynamic}
                        </p>
                      )}
                      {therapy?.attachmentStyle && therapy.attachmentStyle !== "unknown" && (
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.72)", lineHeight: 1.5 }}>
                          <span style={{ color: "rgba(26,18,8,0.5)" }}>Attachment style: </span>
                          {therapy.attachmentStyle}
                        </p>
                      )}
                      {therapy?.customNotes && (
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.72)", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                          {therapy.customNotes}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </section>
            )}

            {therapyMessages.length > 0 && (
              <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
                <div className="flex items-center gap-2 mb-3">
                  <MessageSquare size={14} color="#C8522A" />
                  <p style={SECTION_LABEL_STYLE}>Conversation</p>
                </div>
                <div className="space-y-3">
                  {therapyMessages.map((message, idx) => {
                    const isUserMessage = message.role === "user";
                    return (
                      <div key={idx} className={isUserMessage ? "flex justify-end" : "flex justify-start"}>
                        <div
                          style={{
                            maxWidth: "84%",
                            borderRadius: isUserMessage ? "12px 12px 4px 12px" : "12px 12px 12px 4px",
                            backgroundColor: isUserMessage ? "#F5E8E0" : "#FFFFFF",
                            border: "1px solid #E8E0D4",
                            padding: "8px 10px",
                          }}
                        >
                          <p
                            style={{
                              fontFamily: "'DM Sans', sans-serif",
                              fontSize: 10.5,
                              fontWeight: 600,
                              color: "rgba(26,18,8,0.5)",
                              marginBottom: 3,
                            }}
                          >
                            {isUserMessage ? "You" : "Therapist"}
                          </p>
                          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                            {message.content}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {!therapyHasDetails && (
              <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "rgba(26,18,8,0.58)" }}>
                  No messages or notes were saved for this therapy session.
                </p>
              </section>
            )}
          </>
        )}

        {screenshots.length > 0 && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <div className="flex items-center gap-2 mb-3">
              <Image size={14} color="#C8522A" />
              <p style={SECTION_LABEL_STYLE}>Uploaded screenshots</p>
              <span style={{ marginLeft: "auto", fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.52)" }}>
                {screenshots.length}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {screenshots.map((screenshot, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    haptics.light();
                    setLightboxIndex(idx);
                  }}
                  aria-label={`View screenshot ${idx + 1} larger`}
                  className="cursor-pointer overflow-hidden transition-transform active:scale-[0.985]"
                  style={{
                    display: "block",
                    width: "100%",
                    padding: 0,
                    aspectRatio: "9 / 16",
                    borderRadius: 12,
                    border: "1px solid rgba(26,18,8,0.09)",
                    backgroundColor: "#F5EFE6",
                  }}
                >
                  <R2Image
                    srcOrKey={screenshot}
                    alt={`Screenshot ${idx + 1}`}
                    style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
                  />
                </button>
              ))}
            </div>
          </section>
        )}

        {(goalNote || plainTheirMessage || yourDraft) && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            {goalNote && (
              <div>
                <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 6 }}>Your goal / note</p>
                <p style={BODY_TEXT_STYLE}>{goalNote}</p>
              </div>
            )}
            {goalNote && plainTheirMessage && <div style={DIVIDER_STYLE} />}
            {plainTheirMessage && (
              <div>
                <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 6 }}>Their message</p>
                <p style={BODY_TEXT_STYLE}>{plainTheirMessage}</p>
              </div>
            )}
            {(goalNote || plainTheirMessage) && yourDraft && <div style={DIVIDER_STYLE} />}
            {yourDraft && (
              <div>
                <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 6 }}>Your draft</p>
                <p style={{ ...BODY_TEXT_STYLE, color: "rgba(26,18,8,0.72)", fontStyle: "italic" }}>
                  &ldquo;{yourDraft}&rdquo;
                </p>
              </div>
            )}
          </section>
        )}

        {isQuick && nextMove && showNextMove && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <div className="flex items-center gap-2 mb-3">
              <MessageSquareText size={14} color="#C8522A" />
              <p style={SECTION_LABEL_STYLE}>Next move</p>
            </div>
            {(() => {
              const a = getActionLabel(nextMove);
              return (
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    style={{
                      borderRadius: 999,
                      padding: "5px 12px",
                      backgroundColor: a.bg,
                      color: a.color,
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      fontWeight: 600,
                    }}
                  >
                    {a.label}
                  </span>
                  {typeof interestSignal === "number" && (
                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.58)" }}>
                      Interest: {interestSignal}/100
                    </span>
                  )}
                </div>
              );
            })()}
            {timing && (
              <div className="mt-3 flex items-start gap-2">
                <Timer size={14} strokeWidth={1.8} color="rgba(26,18,8,0.45)" style={{ marginTop: 2, flexShrink: 0 }} />
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.68)", lineHeight: 1.5 }}>
                  {timing}
                </p>
              </div>
            )}
          </section>
        )}

        {isQuick && waitReason && (
          <section
            className="mt-3"
            style={{ backgroundColor: "#FEF3E2", borderRadius: 16, border: "1px solid rgba(212,168,83,0.28)", padding: "14px 16px" }}
          >
            <div className="flex items-center gap-2 mb-2">
              <Clock size={14} color="#B8860B" />
              <p style={{ ...SECTION_LABEL_STYLE, color: "#7A5400" }}>Don't reply yet</p>
            </div>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "rgba(26,18,8,0.72)", lineHeight: 1.5 }}>
              {waitReason}
            </p>
          </section>
        )}

        {isQuick && showProTip && (
          <section className="mt-3" style={{ backgroundColor: "#F5E8E0", borderRadius: 16, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, color: "#A8401C", marginBottom: 6 }}>Pro tip</p>
            <p style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 18, fontStyle: "italic", color: "#1A1208", lineHeight: 1.4 }}>
              &ldquo;{proTipText}&rdquo;
            </p>
          </section>
        )}

        {isQuick && (conversationContext || unrepliedList.length > 0) && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            {conversationContext && (
              <div>
                <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 6 }}>Conversation context</p>
                <p style={MUTED_BODY_STYLE}>{conversationContext}</p>
              </div>
            )}
            {conversationContext && unrepliedList.length > 0 && <div style={DIVIDER_STYLE} />}
            {unrepliedList.length > 0 && (
              <div>
                <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Messages to reply to</p>
                <div className="space-y-2">
                  {unrepliedList.map((msg, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <CornerDownRight size={13} strokeWidth={2} color="#C8522A" style={{ marginTop: 3, flexShrink: 0 }} />
                      <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.75)", lineHeight: 1.5 }}>
                        &ldquo;{msg}&rdquo;
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {isQuick && hasDetectedMeta && detectedMeta && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Detected from screenshots</p>
            <div className="flex flex-wrap gap-2">
              {detectedMeta.platform && detectedMeta.platform !== "unknown" && (
                <span style={{ ...chipBase, backgroundColor: "#F5E8E0", color: "#A8401C" }}>
                  {detectedMeta.platform}
                </span>
              )}
              {detectedMeta.deliveryStatus && detectedMeta.deliveryStatus !== "unknown" && (
                <span style={neutralChip}>{detectedMeta.deliveryStatus === "read" ? "✓✓ read" : detectedMeta.deliveryStatus}</span>
              )}
              {detectedMeta.timestamp && <span style={neutralChip}>{detectedMeta.timestamp}</span>}
              {detectedMeta.groupName && <span style={neutralChip}>{detectedMeta.groupName}</span>}
              {detectedMeta.isMessageRequest === true && (
                <span style={{ ...chipBase, backgroundColor: "rgba(200,82,42,0.1)", color: "#A8401C" }}>
                  message request
                </span>
              )}
              {Array.isArray(detectedMeta.reactions) && detectedMeta.reactions.length > 0 && (
                <span style={neutralChip}>{detectedMeta.reactions.join(" ")}</span>
              )}
            </div>
          </section>
        )}

        {isQuick && draftAnalysis && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Draft analysis</p>
            {draftAnalysis.verdict && (
              <p
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 18,
                  fontStyle: "italic",
                  color: "#1A1208",
                  lineHeight: 1.4,
                  marginBottom: 10,
                }}
              >
                &ldquo;{draftAnalysis.verdict}&rdquo;
              </p>
            )}
            {typeof draftAnalysis.confidenceScore === "number" && (
              <div className="mb-3">
                <div className="flex items-center justify-between mb-1.5">
                  <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.58)" }}>Confidence</span>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: "#1A1208" }}>{draftAnalysis.confidenceScore}/100</span>
                </div>
                <div className="w-full overflow-hidden" style={{ height: 6, borderRadius: 100, backgroundColor: "#E8E0D4" }}>
                  <div style={{ width: `${draftAnalysis.confidenceScore}%`, height: "100%", borderRadius: 100, backgroundColor: "#7A9E7E" }} />
                </div>
              </div>
            )}
            {Array.isArray(draftAnalysis.strengths) && draftAnalysis.strengths.length > 0 && (
              <div className="mb-2.5">
                <p style={{ fontSize: 11.5, fontWeight: 600, color: "#58745A", marginBottom: 5, fontFamily: "'DM Sans', sans-serif" }}>Strengths</p>
                <div className="flex flex-wrap gap-2">
                  {draftAnalysis.strengths.map((s: string, i: number) => (
                    <span key={i} style={{ ...chipBase, backgroundColor: "rgba(122,158,126,0.14)", color: "#58745A" }}>
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {Array.isArray(draftAnalysis.issues) && draftAnalysis.issues.length > 0 && (
              <div>
                <p style={{ fontSize: 11.5, fontWeight: 600, color: "#A8401C", marginBottom: 5, fontFamily: "'DM Sans', sans-serif" }}>Could improve</p>
                <div className="flex flex-wrap gap-2">
                  {draftAnalysis.issues.map((s: string, i: number) => (
                    <span key={i} style={{ ...chipBase, backgroundColor: "rgba(200,82,42,0.1)", color: "#A8401C" }}>
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {vibeCheck && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 10 }}>Vibe check</p>
            <div className="grid grid-cols-2">
              <div style={{ paddingRight: 12 }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.52)", marginBottom: 2 }}>Energy</p>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 500, color: "#1A1208", textTransform: "capitalize" }}>
                  {vibeCheck.theirEnergy || "N/A"}
                </p>
              </div>
              <div style={{ paddingLeft: 12, borderLeft: "1px solid rgba(26,18,8,0.08)" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.52)", marginBottom: 2 }}>Interest</p>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, fontWeight: 500, color: "#1A1208" }}>
                  {vibeCheck.interestLevel ?? "N/A"}%
                </p>
              </div>
            </div>
            {Array.isArray(vibeCheck.greenFlags) && vibeCheck.greenFlags.length > 0 && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(26,18,8,0.07)" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#58745A", marginBottom: 6 }}>Green flags</p>
                <div className="flex flex-wrap gap-2">
                  {vibeCheck.greenFlags.map((flag: string, i: number) => (
                    <span key={i} style={{ ...chipBase, backgroundColor: "rgba(122,158,126,0.14)", color: "#58745A" }}>
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {Array.isArray(vibeCheck.redFlags) && vibeCheck.redFlags.length > 0 && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(26,18,8,0.07)" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#A8401C", marginBottom: 6 }}>Red flags</p>
                <div className="flex flex-wrap gap-2">
                  {vibeCheck.redFlags.map((flag: string, i: number) => (
                    <span key={i} style={{ ...chipBase, backgroundColor: "rgba(200,82,42,0.1)", color: "#A8401C" }}>
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {isQuick && suggestions && TONE_ORDER.some((t) => optionsForTone(t).length > 0) && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <div className="flex items-center gap-2 mb-3">
              <Zap size={14} color="#C8522A" />
              <p style={SECTION_LABEL_STYLE}>Suggested replies</p>
            </div>
            {(((response as any)?.modelUsed || (response as any)?.siVersion)) && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "rgba(26,18,8,0.48)", marginBottom: 8 }}>
                {[friendlyModelName((response as any)?.modelUsed), (response as any)?.siVersion ? `SI ${(response as any).siVersion}` : null].filter(Boolean).join(" · ")}
              </p>
            )}

            <div className="flex gap-1.5 overflow-x-auto pb-2 no-scrollbar" style={{ marginLeft: -2, marginRight: -2, paddingLeft: 2, paddingRight: 2 }}>
              {TONE_ORDER.filter((t) => optionsForTone(t).length > 0).map((tone) => {
                const isActive = activeTone === tone;
                return (
                  <button
                    key={tone}
                    onClick={() => {
                      setActiveTone(tone);
                      haptics.light();
                    }}
                    className="cursor-pointer shrink-0"
                    style={{
                      borderRadius: 100,
                      padding: "7px 13px",
                      backgroundColor: isActive ? "#1A1208" : "transparent",
                      color: isActive ? "#FFFFFF" : "rgba(26,18,8,0.58)",
                      border: isActive ? "1px solid #1A1208" : "1px solid #E8E0D4",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12,
                      fontWeight: 500,
                      transition: "all 0.2s ease",
                    }}
                  >
                    {TONE_LABELS[tone]}
                  </button>
                );
              })}
            </div>

            {selectedOption ? (
              <>
                <div className="space-y-3 mt-3">
                  {selectedOption.replies.map((replyItem: any, idx: number) => {
                    const key = `replay-${activeTone}-${cursor}-${idx}`;
                    const isCopied = copiedKey === key;
                    return (
                      <button
                        key={idx}
                        onClick={() => handleCopy(replyItem.reply, key)}
                        className="w-full text-left cursor-pointer transition-all active:scale-[0.99]"
                        style={{
                          backgroundColor: "#FFFFFF",
                          border: "1px solid #E8E0D4",
                          borderRadius: 12,
                          padding: "12px 14px",
                        }}
                      >
                        {replyItem.originalMessage ? (
                          <div className="flex items-start gap-1.5 mb-2">
                            <CornerDownRight size={13} strokeWidth={2} color="rgba(26,18,8,0.35)" style={{ marginTop: 3, flexShrink: 0 }} />
                            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontStyle: "italic", color: "rgba(26,18,8,0.58)", lineHeight: 1.4 }}>
                              &ldquo;{replyItem.originalMessage}&rdquo;
                            </span>
                          </div>
                        ) : null}
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, color: "#1A1208", lineHeight: 1.5, paddingLeft: 12, borderLeft: "2px solid #C8522A" }}>
                          {replyItem.reply}
                        </p>
                        <div className="mt-2 flex items-center gap-1.5" style={{ color: isCopied ? "#58745A" : "rgba(26,18,8,0.45)", fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600 }}>
                          {isCopied ? <Check size={13} /> : <Copy size={13} />}
                          <span>{isCopied ? "Copied" : "Copy"}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {selectedOption.conversationHook && (
                  <button
                    onClick={() => handleCopy(selectedOption.conversationHook, `replay-hook-${activeTone}-${cursor}`)}
                    className="w-full text-left cursor-pointer transition-all active:scale-[0.99] mt-2"
                    style={{
                      backgroundColor: "#F5E8E0",
                      border: "1px solid rgba(200,82,42,0.16)",
                      borderRadius: 12,
                      padding: "12px 14px",
                    }}
                  >
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <Link2 size={13} strokeWidth={2} color="#C8522A" />
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, color: "#A8401C" }}>
                        Conversation hook
                      </span>
                    </div>
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "#1A1208", lineHeight: 1.5 }}>
                      {selectedOption.conversationHook}
                    </p>
                  </button>
                )}
              </>
            ) : (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.5)", marginTop: 12 }}>
                No replies saved for this style.
              </p>
            )}

            {activeOptions.length > 1 && (
              <div className="flex items-center justify-between mt-4 pt-3" style={{ borderTop: "1px solid rgba(26,18,8,0.08)" }}>
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 500, color: "rgba(26,18,8,0.58)" }}>
                  Variation {(cursor % activeOptions.length) + 1} of {activeOptions.length}
                </span>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      haptics.light();
                      setToneCursor((prev) => ({
                        ...prev,
                        [activeTone]: cursor > 0 ? cursor - 1 : activeOptions.length - 1,
                      }));
                    }}
                    className="cursor-pointer flex items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: "#F5E8E0", border: "1px solid #E8E0D4", color: "#C8522A" }}
                  >
                    <ChevronLeft size={15} strokeWidth={2.5} />
                  </button>
                  <button
                    onClick={() => {
                      haptics.light();
                      setToneCursor((prev) => ({
                        ...prev,
                        [activeTone]: (cursor + 1) % activeOptions.length,
                      }));
                    }}
                    className="cursor-pointer flex items-center justify-center"
                    style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: "#F5E8E0", border: "1px solid #E8E0D4", color: "#C8522A" }}
                  >
                    <ChevronRight size={15} strokeWidth={2.5} />
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {isQuick && summaryText && (
          <div className="mt-3">
            <FriendSummaryCard
              summary={summaryText}
              shouldWait={Boolean((response as any)?.shouldWait ?? (parsed as any).shouldWait)}
              extractedUnrepliedMessages={(response as any)?.extractedUnrepliedMessages ?? (parsed as any).extractedUnrepliedMessages ?? []}
            />
          </div>
        )}

        {!isTherapist && history.length > 0 && (
          <section className="mt-3" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 8 }}>Practice turns</p>
            <div className="space-y-3">
              {history.map((turn: any, idx: number) => {
                const predictedReply =
                  typeof turn?.result?.predictedReply === "string" ? turn.result.predictedReply.trim() : "";
                const rewrites = turn?.result?.rewrites || {};
                const rewriteKeys = (["safe", "bold", "spicy", "you"] as const).filter(
                  (k) => typeof rewrites?.[k] === "string" && rewrites[k].trim()
                );
                const hasPrediction = Boolean(predictedReply || rewriteKeys.length > 0);
                return (
                  <div key={idx}>
                    <div className="flex justify-end mb-1">
                      <div
                        style={{
                          maxWidth: "84%",
                          borderRadius: "12px 12px 4px 12px",
                          backgroundColor: "#F5E8E0",
                          border: "1px solid #E8E0D4",
                          padding: "8px 10px",
                        }}
                      >
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208" }}>
                          {turn.draft}
                        </p>
                      </div>
                    </div>
                    {hasPrediction && (
                      <div className="flex justify-start">
                        <div
                          style={{
                            maxWidth: "84%",
                            borderRadius: "12px 12px 12px 4px",
                            backgroundColor: "#FFFFFF",
                            border: "1px solid #E8E0D4",
                            padding: "8px 10px",
                          }}
                        >
                          {predictedReply && (
                            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208" }}>
                              {predictedReply}
                            </p>
                          )}
                          {rewriteKeys.length > 0 && (
                            <div
                              className={predictedReply ? "mt-2 pt-2 space-y-1" : "space-y-1"}
                              style={predictedReply ? { borderTop: "1px solid rgba(26,18,8,0.06)" } : undefined}
                            >
                              {rewriteKeys.map((k) => (
                                <div key={k} className="flex items-start gap-1.5">
                                  <span style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.04em", fontWeight: 600, color: "#A8401C", fontFamily: "'DM Sans', sans-serif", marginTop: 2, flexShrink: 0, width: 38 }}>
                                    {k}
                                  </span>
                                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.65)", lineHeight: 1.4 }}>
                                    {rewrites[k]}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {analysis && (
          <section className="mt-3 mb-2" style={{ ...SURFACE_CARD, padding: "14px 16px" }}>
            <p style={{ ...SECTION_LABEL_STYLE, marginBottom: 10 }}>Session analysis</p>
            <div className="grid grid-cols-3">
              <div style={{ paddingRight: 10 }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.52)", marginBottom: 2 }}>Ghost risk</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14.5, fontWeight: 500, color: "#A8401C" }}>
                  {analysis.ghostRisk ?? "N/A"}%
                </p>
              </div>
              <div style={{ paddingLeft: 10, paddingRight: 10, borderLeft: "1px solid rgba(26,18,8,0.08)" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.52)", marginBottom: 2 }}>Vibe match</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14.5, fontWeight: 500, color: "#58745A" }}>
                  {analysis.vibeMatch ?? "N/A"}%
                </p>
              </div>
              <div style={{ paddingLeft: 10, borderLeft: "1px solid rgba(26,18,8,0.08)" }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.52)", marginBottom: 2 }}>Effort</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14.5, fontWeight: 500, color: "#8A6418" }}>
                  {analysis.effortBalance ?? "N/A"}%
                </p>
              </div>
            </div>
            {(analysis.headline || (Array.isArray(analysis.insights) && analysis.insights.length > 0)) && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(26,18,8,0.07)" }}>
                {analysis.headline && (
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208", marginBottom: 8, lineHeight: 1.5, fontWeight: 500 }}>
                    {analysis.headline}
                  </p>
                )}
                {Array.isArray(analysis.insights) && analysis.insights.length > 0 && (
                  <div className="space-y-1.5">
                    {analysis.insights.map((item: string, i: number) => (
                      <p key={i} style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.68)", lineHeight: 1.45 }}>
                        • {item}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      <AnimatePresence>
        {lightboxIndex !== null && activeScreenshot && (
          <>
            <motion.div
              key="screenshot-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[110]"
              style={{ backgroundColor: "rgba(26,18,8,0.6)", backdropFilter: "blur(8px)" }}
              onClick={() => setLightboxIndex(null)}
              aria-hidden="true"
            />
            <motion.div
              key="screenshot-dialog"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-[111] flex items-center justify-center px-4"
              style={{ pointerEvents: "none" }}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`Screenshot ${lightboxIndex + 1} of ${screenshots.length}`}
                className="flex flex-col items-center"
                style={{
                  pointerEvents: "auto",
                  width: "min(94vw, 424px)",
                  maxHeight: "94dvh",
                  backgroundColor: "#FDFAF5",
                  borderRadius: 20,
                  padding: 12,
                  border: "1px solid rgba(26,18,8,0.09)",
                  boxShadow: "0 20px 60px rgba(26,18,8,0.25)",
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <div
                  className="flex items-center justify-center overflow-hidden"
                  style={{
                    width: "100%",
                    minHeight: 180,
                    maxHeight: "calc(94dvh - 86px)",
                    borderRadius: 12,
                    backgroundColor: "#F5EFE6",
                  }}
                >
                  <R2Image
                    srcOrKey={activeScreenshot}
                    alt={`Screenshot ${lightboxIndex + 1}`}
                    style={{
                      display: "block",
                      maxWidth: "min(90vw, 100%)",
                      maxHeight: "min(80vh, calc(94dvh - 86px))",
                      width: "auto",
                      height: "auto",
                      objectFit: "contain",
                      borderRadius: 12,
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setLightboxIndex(null)}
                  className="cursor-pointer w-full"
                  style={{
                    marginTop: 10,
                    height: 44,
                    borderRadius: 100,
                    backgroundColor: "#F5EFE6",
                    border: "1px solid #E8E0D4",
                    color: "#1A1208",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13.5,
                    fontWeight: 600,
                  }}
                >
                  Close
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

function HistorySessionShell({
  onBack,
  children,
}: {
  onBack: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(72px + env(safe-area-inset-bottom))" }}
    >
      <GrainOverlay />
      <div
        className="relative z-10 max-w-[430px] mx-auto"
        style={{ padding: "calc(16px + env(safe-area-inset-top)) clamp(16px, 5vw, 20px) 0" }}
      >
        <header className="flex items-center gap-3 mb-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to history"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}
          >
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <div className="min-w-0 flex-1">
            <h1
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 26,
                fontWeight: 700,
                lineHeight: 1.05,
                letterSpacing: "-0.02em",
                color: "#1A1208",
              }}
            >
              Session Replay
            </h1>
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

export function HistoryScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { authUser, userId } = useAppContext();
  const [sessions, setSessions] = useState<Session[]>([]);
  const sessionsRef = useRef<Session[]>([]);
  sessionsRef.current = sessions;
  const [showFilter, setShowFilter] = useState(false);
  const [activeFilter, setActiveFilter] = useState<ModeFilter>("All");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [legacyLoadError, setLegacyLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreRef = useRef(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const deletingKeyRef = useRef<string | null>(null);
  const [deleteDialogMeta, setDeleteDialogMeta] = useState<DeleteDialogMeta | null>(null);
  const [deleteError, setDeleteError] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncingPending, setSyncingPending] = useState(false);
  const listScrollRef = useRef(0);
  const wasShowingDetailRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const sessionParam = useMemo(
    () => new URLSearchParams(location.search).get("session"),
    [location.search]
  );
  const selectedSession = useMemo(
    () =>
      sessionParam
        ? sessions.find((session) => getSessionKey(session) === sessionParam) || null
        : null,
    [sessions, sessionParam]
  );
  const confirmDeleteKey = deleteDialogMeta?.key ?? null;
  const isDeletingDialog = Boolean(confirmDeleteKey && deletingKey === confirmDeleteKey);

  useEffect(() => {
    deletingKeyRef.current = deletingKey;
  }, [deletingKey]);

  useEffect(() => {
    if (!authUser?.uid) {
      setPendingCount(0);
      return;
    }
    const refreshPending = () => setPendingCount(readPendingSessionCount(authUser.uid));
    refreshPending();
    window.addEventListener("storage", refreshPending);
    window.addEventListener("online", refreshPending);
    window.addEventListener("focus", refreshPending);
    return () => {
      window.removeEventListener("storage", refreshPending);
      window.removeEventListener("online", refreshPending);
      window.removeEventListener("focus", refreshPending);
    };
  }, [authUser?.uid, reload]);

  useEffect(() => {
    if (!authUser?.uid) return;
    let alive = true;
    const hasLoadedSessions = sessionsRef.current.length > 0;
    if (hasLoadedSessions) {
      setRefreshing(true);
      setRefreshError(false);
    } else {
      setLoading(true);
      setLoadError(false);
    }
    setLegacyLoadError(false);
    const load = async () => {
      try {
        const [response, therapistResult] = await Promise.all([
          getSessions(userId || authUser.uid, 50, 0),
          getTherapistSessions(authUser.uid)
            .then((therapistSessions) => ({ sessions: therapistSessions, ok: true as const }))
            .catch(() => ({ sessions: [] as any[], ok: false as const })),
        ]);
        const therapistItems = (therapistResult.sessions || []).map(normalizeLegacyTherapistSession);
        const combined = mergeSessions([], [...(response.sessions || []), ...therapistItems]);
        if (alive) {
          if (!therapistResult.ok) setLegacyLoadError(true);
          setSessions(combined);
          setHasMore(Boolean(response.pagination?.hasMore));
          setNextOffset(response.sessions?.length || 0);
          setLoadError(false);
          setRefreshError(false);
        }
      } catch {
        if (alive) {
          if (hasLoadedSessions) {
            setRefreshError(true);
          } else {
            setLoadError(true);
          }
        }
      } finally {
        if (alive) {
          setLoading(false);
          setRefreshing(false);
          setPendingCount(readPendingSessionCount(authUser.uid));
        }
      }
    };
    void load();
    return () => { alive = false; };
  }, [authUser?.uid, userId, reload]);

  useEffect(() => {
    if (!showFilter) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowFilter(false);
        window.requestAnimationFrame(() => filterButtonRef.current?.focus());
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [showFilter]);

  const filterOptions = useMemo<ModeFilter[]>(() => {
    const present = new Set(sessions.map((session) => getSessionMode(session)));
    return ["All", ...MODE_FILTERS.filter((mode) => present.has(mode))];
  }, [sessions]);

  useEffect(() => {
    if (!filterOptions.includes(activeFilter)) setActiveFilter("All");
  }, [filterOptions, activeFilter]);

  useEffect(() => {
    if (!loading && sessions.length === 0) {
      setQuery("");
      setActiveFilter("All");
      setShowFilter(false);
    }
  }, [loading, sessions.length]);

  const searchIndex = useMemo(() => {
    const index = new Map<string, string>();
    for (const session of sessions) {
      index.set(getSessionKey(session), getSessionSearchText(session));
    }
    return index;
  }, [sessions]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sessions.filter((session) => {
      const matchesFilter = activeFilter === "All" || getSessionMode(session) === activeFilter;
      if (!matchesFilter) return false;
      if (tokens.length === 0) return true;
      const text = searchIndex.get(getSessionKey(session)) || "";
      return tokens.every((token) => text.includes(token));
    });
  }, [sessions, activeFilter, query, searchIndex]);

  useEffect(() => {
    if (selectedSession) {
      wasShowingDetailRef.current = true;
      window.scrollTo(0, 0);
    } else if (wasShowingDetailRef.current && !sessionParam) {
      wasShowingDetailRef.current = false;
      const frame = window.requestAnimationFrame(() => {
        window.scrollTo(0, listScrollRef.current);
      });
      return () => window.cancelAnimationFrame(frame);
    }
  }, [selectedSession, sessionParam]);

  useEffect(() => {
    if (!confirmDeleteKey) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => cancelDeleteRef.current?.focus(), 30);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!deletingKeyRef.current) {
          setDeleteDialogMeta(null);
          setDeleteError(false);
        }
        return;
      }
      if (event.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus();
    };
  }, [confirmDeleteKey]);

  const reloadSessions = () => setReload((value) => value + 1);

  const focusFilterTrigger = () => window.requestAnimationFrame(() => filterButtonRef.current?.focus());

  const selectFilter = (opt: ModeFilter) => {
    setActiveFilter(opt);
    setShowFilter(false);
    haptics.light();
    focusFilterTrigger();
  };

  const clearActiveFilter = () => {
    setActiveFilter("All");
    haptics.light();
    focusFilterTrigger();
  };

  const toggleFilterPanel = () => {
    haptics.light();
    setShowFilter((prev) => !prev);
  };

  const loadMore = async () => {
    if (!authUser?.uid || loadMoreRef.current) return;
    loadMoreRef.current = true;
    setLoadingMore(true);
    try {
      const response = await getSessions(userId || authUser.uid, 50, nextOffset);
      setSessions((previous) => mergeSessions(previous, response.sessions || []));
      setNextOffset((offset) => offset + (response.sessions?.length || 0));
      setHasMore(Boolean(response.pagination?.hasMore));
    } catch { toast("Couldn’t load more history. Try again.", "error"); }
    finally { loadMoreRef.current = false; setLoadingMore(false); }
  };

  const retryPendingSessions = async () => {
    if (!authUser?.uid || syncingPending) return;
    setSyncingPending(true);
    try {
      await flushPendingSessions();
    } finally {
      setSyncingPending(false);
      setPendingCount(readPendingSessionCount(authUser.uid));
      reloadSessions();
    }
  };

  const goBack = () => {
    const idx = typeof window !== "undefined"
      ? (window.history.state as { idx?: number } | null)?.idx
      : undefined;
    if (typeof idx === "number" && idx > 0) {
      navigate(-1);
    } else {
      navigate("/chat", { replace: true });
    }
  };

  const openSession = (session: Session) => {
    listScrollRef.current = window.scrollY;
    navigate(
      { pathname: "/history", search: `?session=${encodeURIComponent(getSessionKey(session))}` },
      { state: { fromHistoryList: true } }
    );
  };

  const closeSession = () => {
    const fromList = Boolean((location.state as { fromHistoryList?: boolean } | null)?.fromHistoryList);
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (fromList && typeof idx === "number" && idx > 0) {
      navigate(-1);
    } else {
      navigate({ pathname: "/history", search: "" }, { replace: true });
    }
  };

  const openDeleteDialog = (session: Session) => {
    if (!isSessionDeletable(session)) {
      toast("Couldn’t delete this session — its record ID is missing.", "error");
      return;
    }
    haptics.medium();
    setDeleteError(false);
    setDeleteDialogMeta({
      key: getSessionKey(session),
      id: session.id,
      mode: session.mode,
      interactionId: session.interaction_id,
      headline: getSessionHeadline(session),
    });
  };

  const dismissDeleteDialog = () => {
    if (deletingKeyRef.current) return;
    setDeleteDialogMeta(null);
    setDeleteError(false);
  };

  const handleDelete = async (meta: DeleteDialogMeta) => {
    if (!authUser?.uid || deletingKeyRef.current) return;
    const key = meta.key;
    deletingKeyRef.current = key;
    setDeletingKey(key);
    setDeleteError(false);
    try {
      if (meta.mode === "therapist") {
        const interactionId = typeof meta.interactionId === "string" ? meta.interactionId.trim() : "";
        if (!interactionId || interactionId === "0") throw new Error("Missing therapy session ID");
        await deleteTherapistSession(authUser.uid, interactionId);
      } else {
        if (!Number.isFinite(meta.id) || meta.id <= 0) throw new Error("Invalid session ID");
        await deleteSession(meta.id);
      }
      setSessions((prev) => sortSessionsNewestFirst(prev.filter((item) => getSessionKey(item) !== key)));
      setDeleteDialogMeta(null);
      toast("Session deleted", "info");
    } catch {
      setDeleteError(true);
      toast("Could not delete session", "error");
    } finally {
      deletingKeyRef.current = null;
      setDeletingKey(null);
    }
  };

  const trimmedQuery = query.trim();
  const hasActiveSearchOrFilter = Boolean(trimmedQuery) || activeFilter !== "All";
  const showScopeHint =
    !loading && hasMore && sessions.length > 0 && hasActiveSearchOrFilter;
  const loadedCountLabel = hasActiveSearchOrFilter
    ? `${filtered.length} of ${sessions.length} loaded`
    : `${sessions.length} session${sessions.length === 1 ? "" : "s"}${hasMore ? " loaded" : ""}`;
  const sessionCountLabel =
    activeFilter !== "All" ? `${loadedCountLabel} · ${activeFilter}` : loadedCountLabel;

  if (selectedSession) {
    return <SessionDetail session={selectedSession} onBack={closeSession} />;
  }

  if (sessionParam) {
    const isLoadingSession = loading && !loadError;
    return (
      <HistorySessionShell onBack={closeSession}>
        {isLoadingSession ? (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            style={{ ...SURFACE_CARD, padding: 16 }}
          >
            <span className="sr-only">Loading session...</span>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <span style={{ display: "block", width: 84, height: 10, borderRadius: 999, backgroundColor: "#EFE7DC" }} />
              <span style={{ display: "block", width: 58, height: 10, borderRadius: 999, backgroundColor: "#EFE7DC" }} />
            </div>
            <span style={{ display: "block", width: "78%", height: 20, borderRadius: 6, backgroundColor: "#EFE7DC", marginBottom: 16 }} />
            <span style={{ display: "block", width: "100%", height: 12, borderRadius: 6, backgroundColor: "#EFE7DC", marginBottom: 8 }} />
            <span style={{ display: "block", width: "62%", height: 12, borderRadius: 6, backgroundColor: "#EFE7DC", marginBottom: 18 }} />
            <span style={{ display: "block", width: "100%", height: 84, borderRadius: 12, backgroundColor: "#F5EFE6" }} />
          </div>
        ) : (
          <div className="mt-6 flex flex-col items-center text-center px-4">
            <div
              className="flex items-center justify-center"
              style={{ width: 56, height: 56, borderRadius: "50%", backgroundColor: "#F5E8E0" }}
            >
              <MessageSquare size={26} strokeWidth={1.5} color="#C8522A" />
            </div>
            <p
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 24,
                fontWeight: 700,
                color: "#1A1208",
                marginTop: 12,
                lineHeight: 1.1,
              }}
            >
              Session not found or removed
            </p>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13.5,
                color: "rgba(26,18,8,0.55)",
                lineHeight: 1.5,
                marginTop: 6,
                maxWidth: 280,
              }}
            >
              {loadError
                ? "We couldn’t load your history right now. Your sessions are still saved."
                : "This session may have been deleted, or it isn’t in the latest loaded history."}
            </p>
            <button
              type="button"
              onClick={closeSession}
              className="cursor-pointer"
              style={{
                marginTop: 16,
                minHeight: 44,
                padding: "0 20px",
                borderRadius: 100,
                backgroundColor: "#1A1208",
                border: "none",
                color: "#FFFFFF",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13.5,
                fontWeight: 600,
              }}
            >
              Back to history
            </button>
          </div>
        )}
      </HistorySessionShell>
    );
  }

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(72px + env(safe-area-inset-bottom))" }}
    >
      <GrainOverlay />
      <div
        className="relative z-10 max-w-[430px] mx-auto"
        style={{ padding: "calc(16px + env(safe-area-inset-top)) clamp(16px, 5vw, 20px) 0" }}
      >
        <header className="flex items-center gap-3 mb-3">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back to Chat"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}
          >
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <div className="min-w-0 flex-1">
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
              History
            </h1>
            <p
              className="truncate"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)", marginTop: 1 }}
            >
              Saved chats and sessions
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                haptics.light();
                reloadSessions();
              }}
              disabled={loading || refreshing}
              aria-label={loading || refreshing ? "Refreshing history" : "Refresh history"}
              className="cursor-pointer flex items-center justify-center shrink-0 transition-colors active:scale-95"
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: "#FDFAF5",
                border: "1px solid #E8E0D4",
                opacity: loading || refreshing ? 0.65 : 1,
              }}
            >
              <RefreshCw
                size={17}
                strokeWidth={1.9}
                color="#1A1208"
                className={loading || refreshing ? "animate-spin" : undefined}
              />
            </button>
            {sessions.length > 0 && (
              <button
                ref={filterButtonRef}
                type="button"
                onClick={toggleFilterPanel}
                aria-label="Filter sessions by mode"
                aria-expanded={showFilter}
                aria-controls="history-filter-panel"
                className="relative cursor-pointer flex items-center justify-center shrink-0 transition-colors active:scale-95"
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  backgroundColor: activeFilter !== "All" || showFilter ? "#F5E8E0" : "#FDFAF5",
                  border: activeFilter !== "All" || showFilter ? "1px solid rgba(200,82,42,0.35)" : "1px solid #E8E0D4",
                }}
              >
                <SlidersHorizontal
                  size={17}
                  strokeWidth={1.9}
                  color={activeFilter !== "All" || showFilter ? "#A8401C" : "#1A1208"}
                />
                {activeFilter !== "All" && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: 8,
                      right: 8,
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      backgroundColor: "#C8522A",
                    }}
                  />
                )}
              </button>
            )}
          </div>
        </header>

        {sessions.length > 0 && (
          <div
            className="flex items-center gap-2 px-3.5 bg-[#FDFAF5] border border-[#E8E0D4] focus-within:border-[#C8522A] transition-colors"
            style={{ height: 44, borderRadius: 14 }}
          >
            <Search size={16} strokeWidth={1.9} color="rgba(26,18,8,0.45)" className="shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search loaded sessions…"
              aria-label="Search loaded sessions"
              className="flex-1 min-w-0 outline-none bg-transparent text-[14px] text-[#1A1208] placeholder:text-[rgba(26,18,8,0.42)]"
              style={{ fontFamily: "'DM Sans', sans-serif" }}
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="cursor-pointer shrink-0 flex items-center justify-center rounded-full"
                style={{ width: 30, height: 30, border: "none", backgroundColor: "rgba(26,18,8,0.06)", color: "rgba(26,18,8,0.55)" }}
              >
                <X size={14} strokeWidth={2.2} />
              </button>
            )}
          </div>
        )}

        {activeFilter !== "All" && (
          <div className="mt-2.5 flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={clearActiveFilter}
              aria-label={`Clear ${activeFilter} filter`}
              className="cursor-pointer inline-flex items-center gap-1.5 transition-transform active:scale-[0.98]"
              style={{
                height: 32,
                padding: "0 9px 0 12px",
                borderRadius: 999,
                backgroundColor: "#F5E8E0",
                border: "1px solid rgba(200,82,42,0.28)",
                color: "#A8401C",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              <span>{activeFilter}</span>
              <X size={13} strokeWidth={2.3} />
            </button>
          </div>
        )}

        <AnimatePresence>
          {showFilter && sessions.length > 0 && (
            <motion.div
              id="history-filter-panel"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              className="mt-2.5"
              style={{
                backgroundColor: "#FDFAF5",
                borderRadius: 16,
                padding: "12px 14px",
                border: "1px solid rgba(26,18,8,0.09)",
                boxShadow: "0 6px 24px rgba(26,18,8,0.06)",
              }}
            >
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "rgba(26,18,8,0.52)",
                  marginBottom: 10,
                }}
              >
                Filter by mode
              </p>
              <div className="flex flex-wrap gap-2">
                {filterOptions.map((opt) => {
                  const isActive = activeFilter === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => selectFilter(opt)}
                      className="cursor-pointer inline-flex items-center gap-1.5"
                      style={{
                        minHeight: 40,
                        padding: "0 14px",
                        borderRadius: 100,
                        backgroundColor: isActive ? "#C8522A" : "#F5EFE6",
                        color: isActive ? "#FFFFFF" : "rgba(26,18,8,0.68)",
                        border: isActive ? "1px solid #C8522A" : "1px solid #E8E0D4",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 13,
                        fontWeight: isActive ? 600 : 500,
                        transition: "background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease",
                      }}
                    >
                      {isActive && <Check size={14} strokeWidth={2.4} />}
                      {opt}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {!loading && sessions.length > 0 && (
          <div className="mt-2.5 flex flex-col items-end gap-0.5">
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)", margin: 0 }}>
              {sessionCountLabel}
            </p>
            {showScopeHint && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.45)", margin: 0 }}>
                Search and filters cover loaded sessions only.
              </p>
            )}
          </div>
        )}

        {refreshError && !loading && sessions.length > 0 && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-3"
            style={{ backgroundColor: "#FBECE6", border: "1px solid rgba(200,82,42,0.24)", borderRadius: 14, padding: "10px 12px" }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#A8401C", margin: 0, lineHeight: 1.4 }}>
              Couldn’t refresh — showing loaded sessions.
            </p>
            <button
              type="button"
              onClick={reloadSessions}
              disabled={refreshing}
              className="cursor-pointer shrink-0 inline-flex items-center justify-center"
              style={{
                minHeight: 40,
                padding: "0 14px",
                borderRadius: 10,
                border: "1px solid rgba(200,82,42,0.25)",
                backgroundColor: "#FDFAF5",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: 600,
                color: "#A8401C",
                opacity: refreshing ? 0.6 : 1,
              }}
            >
              Retry
            </button>
          </div>
        )}

        {legacyLoadError && !loading && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-3"
            style={{ backgroundColor: "#FEF3E2", border: "1px solid rgba(212,168,83,0.35)", borderRadius: 14, padding: "10px 12px" }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#7A5400", margin: 0, lineHeight: 1.4 }}>
              Couldn’t load older therapy sessions.
            </p>
            <button
              type="button"
              onClick={reloadSessions}
              className="cursor-pointer shrink-0 inline-flex items-center justify-center"
              style={{
                minHeight: 40,
                padding: "0 14px",
                borderRadius: 10,
                border: "1px solid #E8E0D4",
                backgroundColor: "#FDFAF5",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: 600,
                color: "#1A1208",
              }}
            >
              Retry
            </button>
          </div>
        )}

        {pendingCount > 0 && !loading && (
          <div
            role="status"
            className="mt-3 flex items-center justify-between gap-3"
            style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: "10px 12px" }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.65)", margin: 0, lineHeight: 1.45 }}>
              {pendingCount} Quick result{pendingCount === 1 ? "" : "s"} waiting to sync — we’ll retry automatically.
            </p>
            <button
              type="button"
              onClick={() => void retryPendingSessions()}
              disabled={syncingPending}
              className="cursor-pointer shrink-0 inline-flex items-center justify-center"
              style={{
                minHeight: 40,
                padding: "0 14px",
                borderRadius: 10,
                border: "1px solid #E8E0D4",
                backgroundColor: "#F5EFE6",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: 600,
                color: "#1A1208",
                opacity: syncingPending ? 0.6 : 1,
              }}
            >
              {syncingPending ? "Syncing…" : "Retry now"}
            </button>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2.5" aria-busy={loading || refreshing}>
          {loading && sessions.length === 0 ? (
            <div role="status" aria-live="polite" className="flex flex-col gap-2.5">
              <span className="sr-only">Loading sessions...</span>
              {[0, 1, 2].map((item) => (
                <div
                  key={item}
                  aria-hidden="true"
                  style={{ ...SURFACE_CARD, padding: 16 }}
                >
                  <div className="flex items-center justify-between" style={{ marginBottom: 12 }}>
                    <span style={{ display: "block", width: 88, height: 10, borderRadius: 999, backgroundColor: "#EFE7DC" }} />
                    <span style={{ display: "block", width: 42, height: 8, borderRadius: 999, backgroundColor: "#EFE7DC" }} />
                  </div>
                  <span style={{ display: "block", width: "72%", height: 16, borderRadius: 6, backgroundColor: "#EFE7DC", marginBottom: 14 }} />
                  <span style={{ display: "block", width: 64, height: 10, borderRadius: 999, backgroundColor: "#EFE7DC" }} />
                </div>
              ))}
            </div>
          ) : loadError && sessions.length === 0 ? (
            <div role="alert" style={{ ...SURFACE_CARD, padding: 20 }}>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", margin: 0, lineHeight: 1.5 }}>
                Couldn’t load your history. Your sessions are still saved.
              </p>
              <button
                type="button"
                onClick={reloadSessions}
                className="cursor-pointer"
                style={{
                  marginTop: 12,
                  minHeight: 44,
                  padding: "0 18px",
                  borderRadius: 100,
                  backgroundColor: "#A8401C",
                  color: "white",
                  border: "none",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                Try again
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col mt-1">
              <div
                className="flex flex-col items-center justify-center px-5"
                style={{
                  backgroundColor: "#FDFAF5",
                  borderRadius: 16,
                  border: "1px dashed rgba(26,18,8,0.16)",
                  padding: "28px 20px",
                }}
              >
                <div
                  className="mb-3 flex items-center justify-center"
                  style={{ width: 56, height: 56, borderRadius: "50%", backgroundColor: "#F5E8E0" }}
                >
                  <MessageSquare size={26} strokeWidth={1.5} color="#C8522A" />
                </div>
                <p
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 15.5,
                    fontWeight: 600,
                    color: "#1A1208",
                    marginBottom: 6,
                    textAlign: "center",
                  }}
                >
                  {hasActiveSearchOrFilter
                    ? hasMore
                      ? "No matches in loaded sessions"
                      : "No matching sessions"
                    : "Your story starts here."}
                </p>
                <p
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13.5,
                    color: "rgba(26,18,8,0.55)",
                    textAlign: "center",
                    marginBottom: hasActiveSearchOrFilter ? 0 : 16,
                    lineHeight: 1.5,
                  }}
                >
                  {hasActiveSearchOrFilter
                    ? hasMore
                      ? "Older sessions aren’t loaded yet. Load more to keep looking."
                      : "Try a different search or filter."
                    : "Analyze a screenshot or type out a message to get started."}
                </p>
                {!hasActiveSearchOrFilter && (
                  <button
                    onClick={() => navigate("/quick")}
                    className="hover-scale fade-press"
                    style={{
                      backgroundColor: "#C8522A",
                      color: "#FFFFFF",
                      border: "none",
                      borderRadius: 100,
                      width: "100%",
                      maxWidth: 280,
                      margin: "0 auto",
                      padding: "12px 20px",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 14.5,
                      fontWeight: 600,
                      cursor: "pointer",
                      boxShadow: "0 4px 12px rgba(200,82,42,0.18)",
                    }}
                  >
                    Start your first session →
                  </button>
                )}
              </div>
            </div>
          ) : (
            filtered.map((session) => {
              const risk = getRisk(session);
              const mode = getSessionMode(session);
              const screenshots = getScreenshots(session);
              const headline = getSessionHeadline(session);
              const key = getSessionKey(session);
              const canDelete = isSessionDeletable(session);
              const isTherapistSession = mode === "Therapist";
              const isDeleting = deletingKey === key;
              const showRisk = !isTherapistSession && risk > 0;
              const riskTone = getRiskTone(risk);
              return (
                <div
                  key={key}
                  className="relative"
                  style={{ ...SURFACE_CARD, overflow: "hidden" }}
                >
                  {showRisk && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: 4,
                        backgroundColor: riskTone.accent,
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => openSession(session)}
                    aria-label={`Open session: ${headline}`}
                    className="block w-full text-left cursor-pointer transition-colors active:bg-[#F5EFE6]"
                    style={{ background: "none", border: "none", padding: 0, color: "inherit" }}
                  >
                    <span
                      className="flex flex-col"
                      style={{ padding: "10px 16px 13px", paddingLeft: showRisk ? 19 : 16 }}
                    >
                      <span
                        className="flex items-center justify-between gap-2"
                        style={{ minHeight: 22, paddingRight: 32 }}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          {isTherapistSession ? (
                            <MessageSquare size={14} strokeWidth={2} color="#C8522A" className="shrink-0" />
                          ) : (
                            <Zap size={14} strokeWidth={2} color="#C8522A" className="shrink-0" />
                          )}
                          <span
                            className="truncate"
                            style={{
                              fontFamily: "'DM Sans', sans-serif",
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: "#1A1208",
                            }}
                          >
                            {mode}
                          </span>
                        </span>
                        <span
                          className="shrink-0"
                          style={{
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: 11,
                            color: "rgba(26,18,8,0.56)",
                            fontWeight: 500,
                          }}
                        >
                          {formatAgo(session.created_at) || formatDate(session.created_at)}
                        </span>
                      </span>
                      <span
                        className="line-clamp-2"
                        style={{
                          marginTop: 12,
                          fontFamily: "'Cormorant Garamond', Georgia, serif",
                          fontSize: 20,
                          fontStyle: "italic",
                          fontWeight: 500,
                          color: "#1A1208",
                          lineHeight: 1.22,
                          wordBreak: "break-word",
                        }}
                      >
                        {headline}
                      </span>
                      {(showRisk || screenshots.length > 0) && (
                        <span className="flex items-center gap-2.5" style={{ marginTop: 10 }}>
                          {showRisk && (
                            <span
                              style={{
                                borderRadius: 999,
                                padding: "3px 8px",
                                backgroundColor: riskTone.tint,
                                color: riskTone.text,
                                fontFamily: "'JetBrains Mono', monospace",
                                fontSize: 10.5,
                                fontWeight: 600,
                                border: `1px solid ${riskTone.border}`,
                                lineHeight: 1.2,
                              }}
                            >
                              {riskTone.label} risk · {risk}%
                            </span>
                          )}
                          {screenshots.length > 0 && (
                            <span className="inline-flex items-center gap-1" style={{ color: "rgba(26,18,8,0.55)" }}>
                              <Image size={12} strokeWidth={2} />
                              <span style={{ fontSize: 11.5, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                                {screenshots.length}
                              </span>
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openDeleteDialog(session)}
                    aria-label={canDelete ? `Delete session: ${headline}` : `Delete unavailable for session: ${headline}`}
                    title={canDelete ? "Delete session" : "This legacy session can’t be deleted"}
                    disabled={!canDelete || isDeleting}
                    className="absolute cursor-pointer flex items-center justify-center transition-colors active:bg-[#F5EFE6]"
                    style={{
                      top: 0,
                      right: 0,
                      width: 44,
                      height: 44,
                      border: "none",
                      background: "none",
                      borderRadius: 14,
                      color: canDelete ? "rgba(26,18,8,0.55)" : "rgba(26,18,8,0.25)",
                      opacity: isDeleting ? 0.4 : 1,
                      cursor: canDelete ? "pointer" : "not-allowed",
                    }}
                  >
                    <Trash2 size={16} strokeWidth={1.8} />
                  </button>
                </div>
              );
            })
          )}
          {!loading && !loadError && hasMore && (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
              className="cursor-pointer"
              style={{
                minHeight: 44,
                padding: "10px 18px",
                borderRadius: 14,
                border: "1px solid #D8CCBC",
                marginTop: 4,
                backgroundColor: "transparent",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                color: "#1A1208",
                opacity: loadingMore ? 0.6 : 1,
              }}
            >
              {loadingMore ? "Loading…" : "Load more history"}
            </button>
          )}
        </div>
      </div>

      <AnimatePresence>
        {deleteDialogMeta && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[100]"
              style={{ backgroundColor: "rgba(26, 18, 8, 0.45)", backdropFilter: "blur(8px)" }}
              onClick={dismissDeleteDialog}
              aria-hidden="true"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ type: "spring", bounce: 0.3, duration: 0.4 }}
              className="fixed inset-x-5 top-1/2 z-[101] max-w-[360px] mx-auto"
              style={{ translateY: "-50%" }}
            >
              <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="delete-session-title"
                aria-describedby="delete-session-desc"
                aria-busy={isDeletingDialog}
                tabIndex={-1}
                style={{
                  backgroundColor: "#FDFAF5",
                  borderRadius: 20,
                  padding: 20,
                  border: "1px solid rgba(26,18,8,0.09)",
                  boxShadow: "0 20px 60px rgba(26,18,8,0.18)",
                  outline: "none",
                }}
              >
                <div className="flex items-center gap-3 mb-3">
                  <div style={{ width: 40, height: 40, borderRadius: "50%", backgroundColor: "#F5E8E0", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <AlertCircle size={20} strokeWidth={1.8} color="#C8522A" />
                  </div>
                  <p id="delete-session-title" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 17, fontWeight: 600, color: "#1A1208" }}>
                    Delete Session?
                  </p>
                </div>
                <p id="delete-session-desc" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", lineHeight: 1.5, marginBottom: deleteError ? 12 : 20 }}>
                  This session will be permanently removed from your history.
                </p>
                {deleteError && (
                  <p
                    role="alert"
                    style={{
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12.5,
                      color: "#A8401C",
                      backgroundColor: "#FBECE6",
                      border: "1px solid rgba(200,82,42,0.2)",
                      borderRadius: 10,
                      padding: "8px 10px",
                      marginBottom: 14,
                      lineHeight: 1.4,
                    }}
                  >
                    Couldn’t delete this session. Check your connection and try again.
                  </p>
                )}
                <div className="flex gap-3">
                  <button
                    ref={cancelDeleteRef}
                    type="button"
                    onClick={dismissDeleteDialog}
                    disabled={isDeletingDialog}
                    style={{
                      flex: 1,
                      height: 48,
                      borderRadius: 100,
                      backgroundColor: "transparent",
                      border: "1px solid #E8E0D4",
                      color: "rgba(26,18,8,0.65)",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 14,
                      cursor: isDeletingDialog ? "not-allowed" : "pointer",
                      opacity: isDeletingDialog ? 0.5 : 1,
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(deleteDialogMeta)}
                    disabled={isDeletingDialog}
                    style={{
                      flex: 1,
                      height: 48,
                      borderRadius: 100,
                      backgroundColor: "#C8522A",
                      border: "none",
                      color: "#FFFFFF",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: isDeletingDialog ? "not-allowed" : "pointer",
                      opacity: isDeletingDialog ? 0.7 : 1,
                    }}
                  >
                    {isDeletingDialog ? "Deleting..." : deleteError ? "Retry" : "Delete"}
                  </button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
