import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  ArrowLeft,
  Check,
  CheckCircle,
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
import { TabBar } from "./TabBar";
import { R2Image } from "./ui/R2Image";
import { FriendSummaryCard } from "./quick/FriendSummaryCard";
import { GrainOverlay } from "./GrainOverlay";
import { useToast } from "./ui/Toast";
import { haptics } from "../utils/haptics";
import { TONE_ORDER, TONE_LABELS, getActionLabel } from "../utils/quickLogic";
import { useAppContext } from "../app-context";
import { deleteSession, deleteTherapistSession, getSessions, getTherapistSessions, Session, SessionResult } from "../../services/dbService";
import { formatShortDate, formatTimeAgo, parseDbDate } from "../utils/formatTime";

const MODE_FILTERS = ["Quick Mode", "Practice", "Therapist", "Session"] as const;
type ModeFilter = "All" | (typeof MODE_FILTERS)[number];

const toMode = (mode?: string): (typeof MODE_FILTERS)[number] =>
  mode === "quick" ? "Quick Mode" : mode === "simulator" ? "Practice" : mode === "therapist" ? "Therapist" : "Session";

const PENDING_SESSIONS_KEY = "rizzbot_pending_sessions";
const QUICK_SCREENSHOT_PLACEHOLDER = "Analyze the conversation screenshot";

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

const getAccentColor = (risk: number) =>
  risk > 65 ? "#C8522A" : risk > 35 ? "#D4A853" : "#7A9E7E";

const formatDate = (isoDate?: string | null) => formatShortDate(isoDate);

const formatAgo = (isoDate?: string | null) => formatTimeAgo(isoDate);

const getRisk = (session: Session) =>
  typeof session.ghost_risk === "number"
    ? session.ghost_risk
    : session.parsedResult?.analysis?.ghostRisk || session.parsedResult?.ghostRisk || 0;

const getScreenshots = (session: Session): string[] => {
  const fromRequest = session.parsedResult?.request?.screenshots;
  const fromResult = session.parsedResult?.screenshots;
  return (fromRequest && fromRequest.length ? fromRequest : fromResult) || [];
};

const friendlyModelName = (model?: string): string | null => {
  if (!model) return null;
  if (model.includes("muse-spark")) return "Spark";
  if (model.includes("deepseek")) return "Deepseek";
  if (model.includes("hy4")) return "Hy4 free";
  if (model.includes("gemini")) return "Gemini (legacy)";
  return model;
};

function SessionDetail({ session, onBack }: { session: Session; onBack: () => void }) {
  const { toast } = useToast();
  const parsed = session.parsedResult || {};
  const screenshots = getScreenshots(session);
  const vibeCheck = parsed.vibeCheck || parsed.response?.vibeCheck;
  const suggestions = parsed.suggestions || parsed.response?.suggestions;
  const response = parsed.response as SessionResult["response"] | undefined;
  const history = parsed.history || [];
  const analysis = parsed.analysis;
  const risk = getRisk(session);
  const accent = getAccentColor(risk);
  const isQuick = session.mode === "quick";
  const isTherapist = session.mode === "therapist";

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
  const copyTimerRef = useRef<number | null>(null);

  const optionsForTone = (tone: string): any[] => {
    let list = suggestions?.[tone];
    if ((!Array.isArray(list) || list.length === 0) && tone === "bold") { list = suggestions?.roast; } if ((!Array.isArray(list) || list.length === 0) && tone === "real") { list = suggestions?.authentic; } if ((!Array.isArray(list) || list.length === 0) && tone === "playful") { list = suggestions?.witty; } {
      // legacy V1 tone aliases folded above
    }
    return Array.isArray(list) ? list.filter((o: any) => o && Array.isArray(o.replies) && o.replies.length > 0) : [];
  };

  const activeOptions = optionsForTone(activeTone);
  const cursor = toneCursor[activeTone] ?? 0;
  const selectedOption = activeOptions.length ? activeOptions[cursor % activeOptions.length] : null;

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

  const labelStyle: React.CSSProperties = {
    fontFamily: "'DM Sans', sans-serif",
    fontSize: 11,
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "rgba(26,18,8,0.55)",
  };

  return (
    <div className="relative min-h-screen pb-[72px]" style={{ backgroundColor: "#F5EFE6" }}>
      <GrainOverlay />
      <div className="relative z-10 px-5 pt-4 max-w-[430px] mx-auto">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to history"
            className="cursor-pointer flex items-center justify-center"
            style={{ color: "rgba(26,18,8,0.7)", width: 44, height: 44 }}
          >
            <ArrowLeft size={21} />
          </button>
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 16,
              fontWeight: 600,
              color: "#1A1208",
            }}
          >
            {isTherapist ? "Therapy session" : "Session Replay"}
          </p>
          <div style={{ width: 21 }} />
        </div>

        <div
          className="mt-4"
          style={{
            backgroundColor: "#FDFAF5",
            borderRadius: 20,
            boxShadow: "0 2px 16px rgba(26,18,8,0.07)",
            overflow: "hidden",
          }}
        >
          <div className="flex">
            <div style={{ width: 4, backgroundColor: accent }} />
            <div className="p-4 flex-1">
              <div className="flex items-center justify-between">
                <span
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    color: "#C8522A",
                    fontWeight: 600,
                  }}
                >
                  {toMode(session.mode)}
                </span>
                <span
                  style={{
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: 11,
                    color: "rgba(26,18,8,0.45)",
                  }}
                >
                  {formatAgo(session.created_at)}
                </span>
              </div>
              <p
                className="mt-1"
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 28,
                  fontStyle: "italic",
                  color: "#1A1208",
                  lineHeight: 1.05,
                }}
              >
                {session.headline || parsed.headline || session.persona_name || "Conversation replay"}
              </p>
              <div className="mt-3 flex items-center gap-3">
                {session.mode !== "therapist" && typeof session.ghost_risk === "number" && session.ghost_risk > 0 && (
                  <span
                    style={{
                      borderRadius: 999,
                      padding: "4px 10px",
                      backgroundColor: "rgba(122,158,126,0.12)",
                      color: accent,
                      fontFamily: "'JetBrains Mono', monospace",
                      fontSize: 11,
                    }}
                  >
                    {risk}% risk
                  </span>
                )}
                {session.persona_name && (
                  <span
                    style={{
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12,
                      color: "rgba(26,18,8,0.55)",
                    }}
                  >
                    Persona: {session.persona_name}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {isTherapist && (
          <>
            {therapySummary && (
              <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
                <p style={{ ...labelStyle, marginBottom: 8 }}>Session summary</p>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
                  {therapySummary}
                </p>
              </div>
            )}

            {therapyHasNotes && (
              <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
                <p style={{ ...labelStyle, marginBottom: 8 }}>Themes &amp; notes</p>
                {therapyThemes.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-3">
                    {therapyThemes.map((theme, i) => (
                      <span
                        key={i}
                        style={{
                          borderRadius: 999,
                          padding: "3px 10px",
                          backgroundColor: "#F5EFE6",
                          border: "1px solid #E8E0D4",
                          color: "rgba(26,18,8,0.7)",
                          fontFamily: "'DM Sans', sans-serif",
                          fontSize: 11,
                        }}
                      >
                        {theme}
                      </span>
                    ))}
                  </div>
                )}
                <div className="space-y-1.5">
                  {therapy?.emotionalState && (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5 }}>
                      <span style={{ color: "rgba(26,18,8,0.45)" }}>Emotional state: </span>
                      {therapy.emotionalState}
                    </p>
                  )}
                  {therapy?.relationshipDynamic && (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5 }}>
                      <span style={{ color: "rgba(26,18,8,0.45)" }}>Dynamic: </span>
                      {therapy.relationshipDynamic}
                    </p>
                  )}
                  {therapy?.attachmentStyle && therapy.attachmentStyle !== "unknown" && (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5 }}>
                      <span style={{ color: "rgba(26,18,8,0.45)" }}>Attachment style: </span>
                      {therapy.attachmentStyle}
                    </p>
                  )}
                  {therapy?.customNotes && (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                      {therapy.customNotes}
                    </p>
                  )}
                </div>
              </div>
            )}

            {therapyMessages.length > 0 && (
              <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
                <div className="flex items-center gap-2 mb-3">
                  <MessageSquare size={15} color="#C8522A" />
                  <p style={labelStyle}>Conversation</p>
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
                              fontSize: 10,
                              letterSpacing: "0.08em",
                              textTransform: "uppercase",
                              color: "rgba(26,18,8,0.45)",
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
              </div>
            )}

            {!therapyHasDetails && (
              <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.55)" }}>
                  No messages or notes were saved for this therapy session.
                </p>
              </div>
            )}
          </>
        )}

        {screenshots.length > 0 && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <div className="flex items-center gap-2 mb-3">
              <Image size={15} color="#C8522A" />
              <p style={labelStyle}>
                Uploaded screenshots
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {screenshots.map((screenshot, idx) => (
                <R2Image
                  key={idx}
                  srcOrKey={screenshot}
                  alt={`Screenshot ${idx + 1}`}
                  style={{
                    width: "100%",
                    aspectRatio: "9 / 16",
                    objectFit: "cover",
                    borderRadius: 12,
                    border: "1px solid #E8E0D4",
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {goalNote && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Your goal / note
            </p>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 14,
                color: "#1A1208",
                lineHeight: 1.55,
              }}
            >
              {goalNote}
            </p>
          </div>
        )}

        {plainTheirMessage && (
          <div className={goalNote ? "mt-3 p-4" : "mt-4 p-4"} style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Their message
            </p>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 14,
                color: "#1A1208",
                lineHeight: 1.55,
              }}
            >
              {plainTheirMessage}
            </p>
          </div>
        )}

        {yourDraft && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Your draft
            </p>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 14,
                color: "rgba(26,18,8,0.75)",
                fontStyle: "italic",
                lineHeight: 1.55,
              }}
            >
              "{yourDraft}"
            </p>
          </div>
        )}

        {isQuick && nextMove && showNextMove && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <div className="flex items-center gap-2 mb-3">
              <MessageSquareText size={15} color="#C8522A" />
              <p style={labelStyle}>Next move</p>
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
                    <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.55)" }}>
                      Interest: {interestSignal}/100
                    </span>
                  )}
                </div>
              );
            })()}
            {timing && (
              <div className="mt-3 flex items-start gap-2">
                <Timer size={14} strokeWidth={1.8} color="rgba(26,18,8,0.4)" style={{ marginTop: 2, flexShrink: 0 }} />
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.65)", lineHeight: 1.5 }}>
                  {timing}
                </p>
              </div>
            )}
          </div>
        )}

        {isQuick && waitReason && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#FEF3E2", borderRadius: 20, border: "1px solid rgba(212,168,83,0.25)" }}>
            <div className="flex items-center gap-2 mb-2">
              <Clock size={15} color="#D4A853" />
              <p style={{ ...labelStyle, color: "#7A5400" }}>Don't reply yet</p>
            </div>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5 }}>
              {waitReason}
            </p>
          </div>
        )}

        {isQuick && showProTip && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#F5E8E0", borderRadius: 20 }}>
            <p style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 17, fontStyle: "italic", color: "#1A1208", lineHeight: 1.45 }}>
              "{proTipText}"
            </p>
          </div>
        )}

        {isQuick && conversationContext && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 6 }}>Conversation context</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.7)", lineHeight: 1.5 }}>
              {conversationContext}
            </p>
          </div>
        )}

        {isQuick && Array.isArray(unreplied) && unreplied.length > 0 && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>Messages to reply to</p>
            <div className="space-y-2">
              {unreplied.map((msg: string, i: number) => (
                <div key={i} className="flex items-start gap-2">
                  <CornerDownRight size={13} strokeWidth={2} color="#C8522A" style={{ marginTop: 3, flexShrink: 0 }} />
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.75)", lineHeight: 1.5 }}>
                    "{msg}"
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {isQuick && detectedMeta && (
          <div className="mt-3 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>Detected from screenshots</p>
            <div className="flex flex-wrap gap-2">
              {detectedMeta.platform && detectedMeta.platform !== "unknown" && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "#F5E8E0", color: "#C8522A", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  {detectedMeta.platform}
                </span>
              )}
              {detectedMeta.deliveryStatus && detectedMeta.deliveryStatus !== "unknown" && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "#F5EFE6", border: "1px solid #E8E0D4", color: "rgba(26,18,8,0.6)", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  {detectedMeta.deliveryStatus === "read" ? "✓✓ read" : detectedMeta.deliveryStatus}
                </span>
              )}
              {detectedMeta.timestamp && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "#F5EFE6", border: "1px solid #E8E0D4", color: "rgba(26,18,8,0.6)", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  {detectedMeta.timestamp}
                </span>
              )}
              {detectedMeta.groupName && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "#F5EFE6", border: "1px solid #E8E0D4", color: "rgba(26,18,8,0.6)", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  {detectedMeta.groupName}
                </span>
              )}
              {detectedMeta.isMessageRequest === true && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "rgba(200,82,42,0.1)", color: "#C8522A", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  message request
                </span>
              )}
              {Array.isArray(detectedMeta.reactions) && detectedMeta.reactions.length > 0 && (
                <span style={{ borderRadius: 999, padding: "3px 10px", backgroundColor: "#F5EFE6", border: "1px solid #E8E0D4", color: "rgba(26,18,8,0.6)", fontSize: 11, fontFamily: "'DM Sans', sans-serif", fontWeight: 500 }}>
                  {detectedMeta.reactions.join(" ")}
                </span>
              )}
            </div>
          </div>
        )}

        {isQuick && draftAnalysis && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>Draft analysis</p>
            {draftAnalysis.verdict && (
              <p
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 17,
                  fontStyle: "italic",
                  color: "#1A1208",
                  lineHeight: 1.45,
                  marginBottom: 8,
                }}
              >
                "{draftAnalysis.verdict}"
              </p>
            )}
            {typeof draftAnalysis.confidenceScore === "number" && (
              <div className="mb-3">
                <div className="flex items-center justify-between mb-1.5">
                  <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.55)" }}>Confidence</span>
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 12, color: "#1A1208" }}>{draftAnalysis.confidenceScore}/100</span>
                </div>
                <div className="w-full overflow-hidden" style={{ height: 6, borderRadius: 100, backgroundColor: "#E8E0D4" }}>
                  <div style={{ width: `${draftAnalysis.confidenceScore}%`, height: "100%", borderRadius: 100, backgroundColor: "#7A9E7E" }} />
                </div>
              </div>
            )}
            {Array.isArray(draftAnalysis.strengths) && draftAnalysis.strengths.length > 0 && (
              <div className="mb-2">
                <p style={{ fontSize: 11, color: "#7A9E7E", marginBottom: 5, fontFamily: "'DM Sans', sans-serif" }}>Strengths</p>
                <div className="flex flex-wrap gap-2">
                  {draftAnalysis.strengths.map((s: string, i: number) => (
                    <span key={i} style={{ borderRadius: 999, padding: "3px 9px", backgroundColor: "rgba(122,158,126,0.12)", color: "#58745A", fontSize: 11, fontFamily: "'DM Sans', sans-serif" }}>
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {Array.isArray(draftAnalysis.issues) && draftAnalysis.issues.length > 0 && (
              <div>
                <p style={{ fontSize: 11, color: "#C8522A", marginBottom: 5, fontFamily: "'DM Sans', sans-serif" }}>Could improve</p>
                <div className="flex flex-wrap gap-2">
                  {draftAnalysis.issues.map((s: string, i: number) => (
                    <span key={i} style={{ borderRadius: 999, padding: "3px 9px", backgroundColor: "rgba(200,82,42,0.12)", color: "#C8522A", fontSize: 11, fontFamily: "'DM Sans', sans-serif" }}>
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {vibeCheck && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Vibe check
            </p>
            <div className="grid grid-cols-2 gap-2 mb-3">
              <div style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 10, border: "1px solid #E8E0D4" }}>
                <p style={{ fontSize: 11, color: "rgba(26,18,8,0.5)", marginBottom: 4 }}>Energy</p>
                <p style={{ fontSize: 14, color: "#1A1208", fontFamily: "'DM Sans', sans-serif", textTransform: "capitalize" }}>{vibeCheck.theirEnergy || "N/A"}</p>
              </div>
              <div style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 10, border: "1px solid #E8E0D4" }}>
                <p style={{ fontSize: 11, color: "rgba(26,18,8,0.5)", marginBottom: 4 }}>Interest</p>
                <p style={{ fontSize: 14, color: "#1A1208", fontFamily: "'DM Sans', sans-serif" }}>{vibeCheck.interestLevel ?? "N/A"}%</p>
              </div>
            </div>
            {Array.isArray(vibeCheck.greenFlags) && vibeCheck.greenFlags.length > 0 && (
              <div className="mb-2">
                <p style={{ fontSize: 11, color: "#7A9E7E", marginBottom: 6 }}>Green flags</p>
                <div className="flex flex-wrap gap-2">
                  {vibeCheck.greenFlags.map((flag: string, i: number) => (
                    <span
                      key={i}
                      style={{
                        borderRadius: 999,
                        padding: "3px 9px",
                        backgroundColor: "rgba(122,158,126,0.12)",
                        color: "#58745A",
                        fontSize: 11,
                      }}
                    >
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {Array.isArray(vibeCheck.redFlags) && vibeCheck.redFlags.length > 0 && (
              <div>
                <p style={{ fontSize: 11, color: "#C8522A", marginBottom: 6 }}>Red flags</p>
                <div className="flex flex-wrap gap-2">
                  {vibeCheck.redFlags.map((flag: string, i: number) => (
                    <span
                      key={i}
                      style={{
                        borderRadius: 999,
                        padding: "3px 9px",
                        backgroundColor: "rgba(200,82,42,0.12)",
                        color: "#C8522A",
                        fontSize: 11,
                      }}
                    >
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {isQuick && suggestions && TONE_ORDER.some((t) => optionsForTone(t).length > 0) && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <div className="flex items-center gap-2 mb-3">
              <Zap size={15} color="#C8522A" />
              <p style={labelStyle}>Suggested replies</p>
            </div>
            {(((response as any)?.modelUsed || (response as any)?.siVersion)) && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "rgba(26,18,8,0.4)", marginBottom: 8 }}>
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
                      color: isActive ? "#FFFFFF" : "rgba(26,18,8,0.55)",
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
                          borderRadius: 14,
                          padding: "12px 14px",
                        }}
                      >
                        {replyItem.originalMessage ? (
                          <div className="flex items-start gap-1.5 mb-2">
                            <CornerDownRight size={13} strokeWidth={2} color="rgba(26,18,8,0.35)" style={{ marginTop: 3, flexShrink: 0 }} />
                            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontStyle: "italic", color: "rgba(26,18,8,0.55)", lineHeight: 1.4 }}>
                              "{replyItem.originalMessage}"
                            </span>
                          </div>
                        ) : null}
                        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14.5, color: "#1A1208", lineHeight: 1.5, paddingLeft: 12, borderLeft: "2px solid #C8522A" }}>
                          {replyItem.reply}
                        </p>
                        <div className="mt-2 flex items-center gap-1.5" style={{ color: isCopied ? "#7A9E7E" : "rgba(26,18,8,0.4)", fontFamily: "'DM Sans', sans-serif", fontSize: 10, textTransform: "uppercase", fontWeight: 600, letterSpacing: "0.05em" }}>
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
                      border: "1px solid #E8E0D4",
                      borderRadius: 14,
                      padding: "12px 14px",
                    }}
                  >
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <Link2 size={13} strokeWidth={2} color="#C8522A" />
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10, fontWeight: 600, letterSpacing: "0.1em", textTransform: "uppercase", color: "#C8522A" }}>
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
              <div className="flex items-center justify-between mt-4 pt-3" style={{ borderTop: "1px solid #E8E0D4" }}>
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 500, color: "rgba(26,18,8,0.55)" }}>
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
                    style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: "#F5E8E0", border: "1px solid #E8E0D4", color: "#C8522A" }}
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
                    style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: "#F5E8E0", border: "1px solid #E8E0D4", color: "#C8522A" }}
                  >
                    <ChevronRight size={15} strokeWidth={2.5} />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {isQuick && summaryText && (
          <div className="mt-4">
            <FriendSummaryCard
              summary={summaryText}
              shouldWait={Boolean((response as any)?.shouldWait ?? (parsed as any).shouldWait)}
              extractedUnrepliedMessages={(response as any)?.extractedUnrepliedMessages ?? (parsed as any).extractedUnrepliedMessages ?? []}
            />
          </div>
        )}

        {!isTherapist && history.length > 0 && (
          <div className="mt-4 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Practice turns
            </p>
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
                                  <span style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600, color: "#C8522A", fontFamily: "'DM Sans', sans-serif", marginTop: 2, flexShrink: 0, width: 38 }}>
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
          </div>
        )}

        {analysis && (
          <div className="mt-4 mb-8 p-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20 }}>
            <p style={{ ...labelStyle, marginBottom: 8 }}>
              Session analysis
            </p>
            <div className="grid grid-cols-3 gap-2 mb-3">
              <div style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 10, border: "1px solid #E8E0D4" }}>
                <p style={{ fontSize: 11, color: "rgba(26,18,8,0.5)" }}>Ghost risk</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14, color: "#C8522A" }}>
                  {analysis.ghostRisk ?? "N/A"}%
                </p>
              </div>
              <div style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 10, border: "1px solid #E8E0D4" }}>
                <p style={{ fontSize: 11, color: "rgba(26,18,8,0.5)" }}>Vibe match</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14, color: "#7A9E7E" }}>
                  {analysis.vibeMatch ?? "N/A"}%
                </p>
              </div>
              <div style={{ backgroundColor: "#FFFFFF", borderRadius: 12, padding: 10, border: "1px solid #E8E0D4" }}>
                <p style={{ fontSize: 11, color: "rgba(26,18,8,0.5)" }}>Effort</p>
                <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 14, color: "#D4A853" }}>
                  {analysis.effortBalance ?? "N/A"}%
                </p>
              </div>
            </div>
            {analysis.headline && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#1A1208", marginBottom: 8 }}>
                {analysis.headline}
              </p>
            )}
            {Array.isArray(analysis.insights) && analysis.insights.length > 0 && (
              <div className="space-y-1">
                {analysis.insights.map((item: string, i: number) => (
                  <p key={i} style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.65)" }}>
                    • {item}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div >
  );
}

export function HistoryScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { authUser, userId } = useAppContext();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [showFilter, setShowFilter] = useState(false);
  const [activeFilter, setActiveFilter] = useState<ModeFilter>("All");
  const [query, setQuery] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [legacyLoadError, setLegacyLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreRef = useRef(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const deletingKeyRef = useRef<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const listScrollRef = useRef(0);
  const wasShowingDetailRef = useRef(false);
  const locationRef = useRef(location);
  locationRef.current = location;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);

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
  const deleteDialogMeta =
    (location.state as { deleteDialog?: DeleteDialogMeta } | null)?.deleteDialog || null;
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
    setLoading(true);
    setLoadError(false);
    setLegacyLoadError(false);
    const load = async () => {
      try {
        const [response, therapistResult] = await Promise.all([
          getSessions(userId || authUser.uid, 50, 0),
          getTherapistSessions(authUser.uid)
            .then((sessions) => ({ sessions, ok: true as const }))
            .catch(() => ({ sessions: [] as any[], ok: false as const })),
        ]);
        const therapistSessions = therapistResult.sessions || [];
        // Normalize legacy Therapist rows into the Session shape so they render in the same list.
        const therapistItems: Session[] = therapistSessions.map((ts: any): Session => {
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
              role: (m.role === "therapist" || m.role === "assistant" ? "therapist" : "user") as
                | "therapist"
                | "user",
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
        });
        const combined = mergeSessions([], [...(response.sessions || []), ...therapistItems]);
        if (alive) {
          if (!therapistResult.ok) setLegacyLoadError(true);
          setSessions(combined);
          setHasMore(Boolean(response.pagination?.hasMore));
          setNextOffset(response.sessions?.length || 0);
        }
      } catch {
        if (alive) setLoadError(true);
      } finally {
        if (alive) {
          setLoading(false);
          setPendingCount(readPendingSessionCount(authUser.uid));
        }
      }
    };
    void load();
    return () => { alive = false; };
  }, [authUser?.uid, userId, reload]);

  const filterOptions = useMemo<ModeFilter[]>(() => {
    const present = new Set(sessions.map((session) => toMode(session.mode)));
    return ["All", ...MODE_FILTERS.filter((mode) => present.has(mode))];
  }, [sessions]);

  useEffect(() => {
    if (!filterOptions.includes(activeFilter)) setActiveFilter("All");
  }, [filterOptions, activeFilter]);

  useEffect(() => {
    if (!loading && sessions.length === 0) {
      setQuery("");
      setActiveFilter("All");
      setShowSearch(false);
      setShowFilter(false);
    }
  }, [loading, sessions.length]);

  const filtered = useMemo(() => {
    return sessions.filter((session) => {
      const mode = toMode(session.mode);
      const matchesFilter = activeFilter === "All" || mode === activeFilter;
      const text = session.headline || session.parsedResult?.headline || session.persona_name || mode;
      const matchesQuery = !query.trim() || text.toLowerCase().includes(query.trim().toLowerCase());
      return matchesFilter && matchesQuery;
    });
  }, [sessions, activeFilter, query]);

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
    if (!loading && !loadError && sessionParam && !selectedSession) {
      navigate({ pathname: "/history", search: "" }, { replace: true });
    }
  }, [loading, loadError, sessionParam, selectedSession, navigate]);

  useEffect(() => {
    if (!confirmDeleteKey) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => cancelDeleteRef.current?.focus(), 30);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!deletingKeyRef.current) navigate(-1);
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
  }, [confirmDeleteKey, navigate]);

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

  const openSession = (session: Session) => {
    listScrollRef.current = window.scrollY;
    navigate(
      { pathname: "/history", search: `?session=${encodeURIComponent(getSessionKey(session))}` },
      { state: { fromHistoryList: true } }
    );
  };

  const closeSession = () => {
    if ((location.state as { fromHistoryList?: boolean } | null)?.fromHistoryList) {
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
    const meta: DeleteDialogMeta = {
      key: getSessionKey(session),
      id: session.id,
      mode: session.mode,
      interactionId: session.interaction_id,
      headline: getSessionHeadline(session),
    };
    const currentState =
      location.state && typeof location.state === "object"
        ? (location.state as Record<string, unknown>)
        : {};
    navigate(location.pathname + location.search, {
      state: { ...currentState, deleteDialog: meta },
    });
  };

  const dismissDeleteDialog = () => {
    if (deletingKeyRef.current) return;
    navigate(-1);
  };

  const handleDelete = async (meta: DeleteDialogMeta) => {
    if (!authUser?.uid || deletingKeyRef.current) return;
    const key = meta.key;
    deletingKeyRef.current = key;
    setDeletingKey(key);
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
      toast("Session deleted", "info");
    } catch {
      toast("Could not delete session", "error");
    } finally {
      deletingKeyRef.current = null;
      setDeletingKey(null);
      const currentDialog = (locationRef.current.state as { deleteDialog?: DeleteDialogMeta } | null)?.deleteDialog;
      if (currentDialog?.key === key) {
        navigate(-1);
      }
    }
  };

  const trimmedQuery = query.trim();
  const hasActiveSearchOrFilter = Boolean(trimmedQuery) || activeFilter !== "All";
  const showScopeHint =
    !loading && hasMore && sessions.length > 0 && (showSearch || hasActiveSearchOrFilter);
  const sessionCountLabel = hasActiveSearchOrFilter
    ? `${filtered.length} of ${sessions.length} loaded`
    : `${sessions.length} session${sessions.length === 1 ? "" : "s"}${hasMore ? " loaded" : ""}`;

  if (selectedSession) {
    return <SessionDetail session={selectedSession} onBack={closeSession} />;
  }

  return (
    <div className="relative min-h-screen pb-[72px]" style={{ backgroundColor: "#F5EFE6" }}>
      <GrainOverlay />
      <div className="relative z-10 px-5 pt-4 max-w-[430px] mx-auto">
        <div className="flex items-center justify-between">
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 22,
              fontWeight: 600,
              color: "#1A1208",
            }}
          >
            History
          </p>
          <div className="flex items-center justify-end">
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  haptics.light();
                  setReload((value) => value + 1);
                }}
                disabled={loading}
                aria-label={loading ? "Refreshing history" : "Refresh history"}
                className="cursor-pointer flex items-center justify-center"
                style={{ width: 44, height: 44, opacity: loading ? 0.4 : 1 }}
              >
                <RefreshCw size={19} strokeWidth={1.8} color="rgba(26,18,8,0.55)" />
              </button>
              {sessions.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      haptics.light();
                      if (showSearch) {
                        setQuery("");
                        setShowSearch(false);
                      } else {
                        setShowSearch(true);
                      }
                    }}
                    aria-label={showSearch ? "Close search" : "Search sessions"}
                    aria-expanded={showSearch}
                    className="cursor-pointer flex items-center justify-center"
                    style={{ width: 44, height: 44 }}
                  >
                    <Search size={20} strokeWidth={1.8} color={showSearch ? "#C8522A" : "rgba(26,18,8,0.55)"} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowFilter((prev) => !prev);
                      haptics.light();
                    }}
                    aria-label="Filter sessions by mode"
                    aria-expanded={showFilter}
                    className="cursor-pointer flex items-center justify-center"
                    style={{ width: 44, height: 44 }}
                  >
                    <SlidersHorizontal
                      size={20}
                      strokeWidth={1.8}
                      color={activeFilter !== "All" ? "#C8522A" : "rgba(26,18,8,0.55)"}
                    />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {!loading && sessions.length > 0 && (
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.5)", marginTop: 4, textAlign: "right" }}>
            {sessionCountLabel}
          </p>
        )}
        {showScopeHint && (
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, color: "rgba(26,18,8,0.45)", marginTop: 2, textAlign: "right" }}>
            Search and filters cover loaded sessions only.
          </p>
        )}

        <AnimatePresence>
          {showSearch && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div
                className="mt-2 flex items-center gap-2 bg-[#FDFAF5] rounded-[100px] border border-[#E8E0D4] px-3 h-[40px] transition-all duration-300 focus-within:border-[#C8522A] focus-within:ring-[3px] focus-within:ring-[#C8522A]/20 shadow-sm"
              >
                <Search size={16} strokeWidth={1.8} color="rgba(26,18,8,0.4)" />
                <input
                  autoFocus
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search loaded sessions..."
                  aria-label="Search loaded sessions"
                  className="flex-1 outline-none bg-transparent text-[14px] text-[#1A1208]"
                  style={{ fontFamily: "'DM Sans', sans-serif" }}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                    className="cursor-pointer flex items-center justify-center"
                    style={{ width: 32, height: 32 }}
                  >
                    <X size={14} strokeWidth={2} color="rgba(26,18,8,0.4)" />
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {showFilter && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="mt-2"
              style={{
                backgroundColor: "#FDFAF5",
                borderRadius: 18,
                padding: "12px 14px",
                boxShadow: "0 4px 20px rgba(26,18,8,0.08)",
              }}
            >
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11,
                  fontWeight: 500,
                  letterSpacing: "0.12em",
                  color: "rgba(26,18,8,0.45)",
                  textTransform: "uppercase",
                  marginBottom: 10,
                }}
              >
                FILTER BY MODE
              </p>
              <div className="flex flex-wrap gap-2">
                {filterOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setActiveFilter(opt);
                      setShowFilter(false);
                      haptics.light();
                    }}
                    className="cursor-pointer"
                    style={{
                      borderRadius: 100,
                      padding: "6px 14px",
                      backgroundColor: activeFilter === opt ? "#C8522A" : "transparent",
                      color: activeFilter === opt ? "#FFFFFF" : "rgba(26,18,8,0.6)",
                      border:
                        activeFilter === opt ? "1px solid #C8522A" : "1px solid #E8E0D4",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {legacyLoadError && !loading && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-3"
            style={{ backgroundColor: "#FEF3E2", border: "1px solid rgba(212,168,83,0.35)", borderRadius: 14, padding: "10px 12px" }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#7A5400", margin: 0 }}>
              Couldn’t load older therapy sessions.
            </p>
            <button
              type="button"
              onClick={() => setReload((value) => value + 1)}
              className="cursor-pointer shrink-0 inline-flex items-center justify-center"
              style={{ minHeight: 44, padding: "0 14px", borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208" }}
            >
              Retry
            </button>
          </div>
        )}

        {pendingCount > 0 && !loading && (
          <div
            role="status"
            className="mt-3"
            style={{ backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: "10px 12px" }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.65)", margin: 0, lineHeight: 1.45 }}>
              {pendingCount} Quick result{pendingCount === 1 ? "" : "s"} waiting to sync — we’ll retry automatically.
            </p>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-2" aria-busy={loading}>
          {loading ? (
            <div role="status" aria-live="polite" className="flex flex-col gap-2">
              <span className="sr-only">Loading sessions...</span>
              {[0, 1, 2].map((item) => (
                <div
                  key={item}
                  aria-hidden="true"
                  style={{
                    backgroundColor: "#FDFAF5",
                    borderRadius: 18,
                    padding: 16,
                    boxShadow: "0 2px 16px rgba(26,18,8,0.07)",
                  }}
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
          ) : loadError ? (
            <div role="alert" style={{ padding: 20, backgroundColor: "#FDFAF5", borderRadius: 16 }}>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", margin: 0 }}>
                Couldn’t load your history. Your sessions are still saved.
              </p>
              <button
                type="button"
                onClick={() => setReload((value) => value + 1)}
                className="cursor-pointer"
                style={{ marginTop: 12, minHeight: 44, padding: "0 18px", borderRadius: 20, backgroundColor: "#A8401C", color: "white", border: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}
              >
                Try again
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col mt-2">
              <div
                className="flex flex-col items-center justify-center py-8 px-6"
                style={{
                  backgroundColor: "#FDFAF5",
                  borderRadius: 20,
                  border: "1px dashed rgba(26,18,8,0.15)",
                }}
              >
                <div className="mb-3 flex items-center justify-center" style={{ width: 56, height: 56, borderRadius: "50%", backgroundColor: "rgba(200,82,42,0.14)" }}>
                  <MessageSquare size={28} strokeWidth={1.5} color="#C8522A" />
                </div>
                <p
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 16,
                    fontWeight: 600,
                    color: "#1A1208",
                    marginBottom: 6,
                    textAlign: "center"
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
                    fontSize: 14,
                    color: "rgba(26,18,8,0.5)",
                    textAlign: "center",
                    marginBottom: 16,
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
                      fontSize: 15,
                      fontWeight: 600,
                      cursor: "pointer",
                      boxShadow: "0 4px 12px rgba(200,82,42,0.2)",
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
              const mode = toMode(session.mode);
              const accent = getAccentColor(risk);
              const screenshots = getScreenshots(session);
              const headline = getSessionHeadline(session);
              const key = getSessionKey(session);
              const canDelete = isSessionDeletable(session);
              const isTherapistSession = session.mode === "therapist";
              const isDeleting = deletingKey === key;
              return (
                <div
                  key={key}
                  style={{
                    backgroundColor: "#FDFAF5",
                    borderRadius: 18,
                    boxShadow: "0 2px 16px rgba(26, 18, 8, 0.07)",
                    width: "100%",
                  }}
                >
                  <div className="flex">
                    <div style={{ width: 4, borderRadius: "18px 0 0 18px", backgroundColor: accent, flexShrink: 0 }} />
                    <div className="p-3 flex-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => openSession(session)}
                        aria-label={`Open session: ${headline}`}
                        className="block w-full text-left cursor-pointer"
                        style={{ background: "none", border: "none", padding: 0, color: "inherit" }}
                      >
                        <span className="flex items-center justify-between">
                          <span className="flex items-center gap-2">
                            {isTherapistSession ? (
                              <MessageSquare size={15} color="#C8522A" />
                            ) : (
                              <Zap size={15} color="#C8522A" />
                            )}
                            <span
                              style={{
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 14,
                                fontWeight: 500,
                                color: "#1A1208",
                              }}
                            >
                              {mode}
                            </span>
                          </span>
                          <span
                            style={{
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: 11,
                              color: "rgba(26,18,8,0.45)",
                              fontWeight: 500,
                            }}
                          >
                            {formatAgo(session.created_at)}
                          </span>
                        </span>
                        <span
                          className="mt-1 line-clamp-1"
                          style={{
                            fontFamily: "'Cormorant Garamond', serif",
                            fontSize: 20,
                            fontStyle: "italic",
                            color: "#1A1208",
                            lineHeight: 1.2,
                          }}
                        >
                          {headline}
                        </span>
                        <span className="mt-2 flex items-center justify-between">
                          <span className="flex items-center gap-3">
                            {!isTherapistSession && risk > 0 && (
                              <span
                                style={{
                                  borderRadius: 999,
                                  padding: "2px 8px",
                                  backgroundColor: "rgba(122,158,126,0.1)",
                                  color: accent,
                                  fontFamily: "'JetBrains Mono', monospace",
                                  fontSize: 10,
                                  fontWeight: 600,
                                  border: `1px solid ${accent}20`
                                }}
                              >
                                {risk}% risk
                              </span>
                            )}
                            {screenshots.length > 0 && (
                              <span className="flex items-center gap-1 opacity-40">
                                <Image size={12} />
                                <span style={{ fontSize: 10, fontFamily: "'DM Sans', sans-serif" }}>{screenshots.length}</span>
                              </span>
                            )}
                          </span>
                          <ChevronRight size={16} color="rgba(26,18,8,0.2)" />
                        </span>
                      </button>
                      <div className="flex items-center gap-3 mt-2 pt-2" style={{ borderTop: "1px solid rgba(26,18,8,0.06)" }}>
                        <button
                          type="button"
                          className="cursor-pointer shrink-0 flex items-center justify-center"
                          onClick={() => openDeleteDialog(session)}
                          aria-label={canDelete ? `Delete session: ${headline}` : `Delete unavailable for session: ${headline}`}
                          disabled={!canDelete || isDeleting}
                          style={{
                            border: "none",
                            background: "none",
                            color: "rgba(26,18,8,0.3)",
                            padding: 0,
                            width: 44,
                            height: 44,
                            opacity: !canDelete ? 0.25 : isDeleting ? 0.4 : 1,
                            cursor: !canDelete ? "not-allowed" : "pointer",
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={() => openSession(session)}
                          className="cursor-pointer flex items-center"
                          style={{
                            minHeight: 44,
                            background: "none",
                            border: "none",
                            padding: "0 2px",
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 13,
                            fontWeight: 500,
                            color: "#C8522A",
                          }}
                        >
                          View →
                        </button>
                      </div>
                    </div>
                  </div>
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
                borderRadius: 16,
                border: "1px solid #D8CCBC",
                marginTop: 8,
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
                style={{ backgroundColor: "#FDFAF5", borderRadius: 24, padding: 20, boxShadow: "0 20px 60px rgba(26,18,8,0.15)", outline: "none" }}
              >
                <div className="flex items-center gap-3 mb-3">
                  <div style={{ width: 40, height: 40, borderRadius: "50%", backgroundColor: "#F5E8E0", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <AlertCircle size={20} strokeWidth={1.8} color="#C8522A" />
                  </div>
                  <p id="delete-session-title" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 17, fontWeight: 600, color: "#1A1208" }}>
                    Delete Session?
                  </p>
                </div>
                <p id="delete-session-desc" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", lineHeight: 1.5, marginBottom: 20 }}>
                  This session will be permanently removed from your history.
                </p>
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
                      color: "rgba(26,18,8,0.6)",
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
                    {isDeletingDialog ? "Deleting..." : "Delete"}
                  </button>
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div >
  );
}
