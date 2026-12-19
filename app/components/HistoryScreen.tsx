import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Copy,
  MessageSquare,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import { useAppContext } from "../app-context";
import { useToast } from "./ui/Toast";
import { deleteSession, getSessions, type Session } from "../../services/dbService";
import { formatTimeAgo } from "../utils/formatTime";
import { TONE_LABELS, TONE_ORDER } from "../utils/quickLogic";
import { THEME, SURFACE_CARD } from "../constants/theme";

function extractSuggestions(session: Session): Array<{ tone: string; texts: string[] }> {
  const sug = session.parsedResult?.response?.suggestions ?? session.parsedResult?.suggestions;
  if (!sug || typeof sug !== "object") return [];
  const groups: Array<{ tone: string; texts: string[] }> = [];
  for (const key of TONE_ORDER) {
    const raw = (sug as any)[key];
    if (!Array.isArray(raw) || !raw.length) continue;
    const texts = raw
      .map((item: any) => {
        if (typeof item === "string") return item.trim();
        if (Array.isArray(item?.bubbles)) return item.bubbles.map((b: any) => b?.text).filter(Boolean).join("\n");
        if (typeof item?.text === "string") return item.text.trim();
        if (typeof item?.reply === "string") return item.reply.trim();
        return "";
      })
      .filter(Boolean);
    if (texts.length) groups.push({ tone: TONE_LABELS[key] || key, texts });
  }
  return groups;
}

export function HistoryScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { userId } = useAppContext();

  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getSessions(userId ?? undefined, 50, 0);
      const quickOnly = (res.sessions || []).filter((s) => {
        const mode = String(s.mode || "").toLowerCase();
        return mode === "quick" || mode === "" || Boolean(s.parsedResult?.response?.suggestions || s.parsedResult?.suggestions);
      });
      setSessions(quickOnly);
    } catch {
      setError("Couldn’t load Quick archive. Try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [userId]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
      toast("Copied", "success");
    } catch {
      toast("Couldn’t copy to clipboard", "error");
    }
  };

  const handleDelete = async (id: number) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await deleteSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      toast("Deleted from archive", "success");
    } catch {
      toast("Couldn’t delete item", "error");
    } finally {
      setDeletingId(null);
    }
  };

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === "number" && idx > 0) navigate(-1);
    else navigate("/chat", { replace: true });
  };

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: THEME.bg,
        paddingBottom: "calc(24px + env(safe-area-inset-bottom))",
      }}
    >
      <div
        className="px-3 sm:px-4 max-w-[560px] mx-auto"
        style={{ paddingTop: "calc(10px + env(safe-area-inset-top))" }}
      >
        <header className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goBack}
              aria-label="Back"
              className="cursor-pointer flex items-center justify-center rounded-xl transition-colors hover:bg-[#EDE4D7]"
              style={{ width: 34, height: 34, border: "none", background: "transparent", color: THEME.ink }}
            >
              <ChevronLeft size={19} strokeWidth={2.2} />
            </button>
            <div>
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
                Quick Archive
              </h1>
              <p style={{ fontFamily: THEME.fontSans, fontSize: 12, color: THEME.inkMuted, margin: "2px 0 0" }}>
                Past Quick Mode scans. Chat threads live in your Chat sidebar.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate("/chat")}
            className="cursor-pointer shrink-0 inline-flex items-center gap-1 rounded-[9px] px-2.5 h-8"
            style={{
              border: "none",
              backgroundColor: THEME.surface,
              boxShadow: THEME.cardShadow,
              color: THEME.ink,
              fontFamily: THEME.fontSans,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            <MessageSquare size={13} /> Chats
          </button>
        </header>

        {loading ? (
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <div key={i} style={{ ...SURFACE_CARD, padding: 14 }}>
                <div className="h-3.5 w-2/3 rounded-full animate-pulse" style={{ backgroundColor: "#EAE1D4" }} />
                <div className="h-2.5 w-1/3 rounded-full animate-pulse mt-2" style={{ backgroundColor: "#EFE7DC" }} />
              </div>
            ))}
          </div>
        ) : error ? (
          <div role="alert" style={{ ...SURFACE_CARD, padding: 18 }} className="text-center">
            <p style={{ fontFamily: THEME.fontSans, fontSize: 13.5, color: THEME.ink, margin: 0 }}>{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="cursor-pointer mt-3 inline-flex items-center gap-1.5 rounded-[9px] px-3.5 h-8"
              style={{ border: "none", backgroundColor: THEME.accent, color: "#fff", fontSize: 12.5, fontWeight: 600 }}
            >
              <RefreshCw size={13} /> Retry
            </button>
          </div>
        ) : sessions.length === 0 ? (
          <div
            className="text-center"
            style={{
              ...SURFACE_CARD,
              border: "1px dashed rgba(26,18,8,0.16)",
              boxShadow: "none",
              padding: "24px 16px",
            }}
          >
            <p style={{ fontFamily: THEME.fontSans, fontSize: 14, fontWeight: 600, color: THEME.ink, margin: 0 }}>
              No Quick Mode history yet
            </p>
            <p style={{ fontFamily: THEME.fontSans, fontSize: 12.5, color: THEME.inkMuted, margin: "4px 0 12px" }}>
              Paste screenshots in Chat for replies with full memory, or run a one-shot scan in Quick.
            </p>
            <button
              type="button"
              onClick={() => navigate("/quick")}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-[9px] px-3.5 h-8"
              style={{ border: "none", backgroundColor: THEME.accent, color: "#fff", fontSize: 12.5, fontWeight: 600 }}
            >
              <Zap size={13} /> Open Quick
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {sessions.map((session) => {
              const isOpen = expandedId === session.id;
              const headline = session.headline || session.parsedResult?.headline || "Quick reply scan";
              const summary =
                typeof session.parsedResult?.response?.vibeCheck === "string"
                  ? session.parsedResult.response.vibeCheck
                  : typeof session.parsedResult?.response?.proTip === "string"
                    ? session.parsedResult.response.proTip
                    : "";
              const groups = extractSuggestions(session);

              return (
                <article key={session.id} style={{ ...SURFACE_CARD, overflow: "hidden" }}>
                  <div className="flex items-center gap-2 px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : session.id)}
                      className="cursor-pointer min-w-0 flex-1 text-left"
                      style={{ border: "none", background: "transparent", padding: 0 }}
                    >
                      <p
                        className="truncate"
                        style={{ fontFamily: THEME.fontSans, fontSize: 13.5, fontWeight: 600, color: THEME.ink, margin: 0 }}
                      >
                        {headline}
                      </p>
                      <p style={{ fontFamily: THEME.fontMono, fontSize: 11, color: THEME.inkSubtle, margin: "2px 0 0" }}>
                        {formatTimeAgo(session.created_at)}
                        {groups.length ? ` · ${groups.reduce((n, g) => n + g.texts.length, 0)} replies` : ""}
                      </p>
                    </button>
                    <button
                      type="button"
                      aria-label="Continue in Chat"
                      title="Continue in Chat"
                      onClick={() =>
                        navigate("/chat", {
                          state: {
                            seedFromQuick: {
                              headline,
                              summary,
                              suggestions: groups.flatMap((g) => g.texts).slice(0, 5),
                            },
                          },
                        })
                      }
                      className="cursor-pointer shrink-0 inline-flex items-center gap-0.5 rounded-lg px-2 h-7 hover:bg-[#F5E8E0]"
                      style={{ border: "none", background: "transparent", color: THEME.accentText, fontSize: 11.5, fontWeight: 600 }}
                    >
                      Chat <ArrowUpRight size={12} />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete"
                      disabled={deletingId === session.id}
                      onClick={() => void handleDelete(session.id)}
                      className="cursor-pointer shrink-0 flex items-center justify-center rounded-lg hover:bg-[#FCECE8]"
                      style={{ width: 28, height: 28, border: "none", background: "transparent", color: THEME.inkMuted }}
                    >
                      <Trash2 size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={isOpen ? "Collapse" : "Expand"}
                      onClick={() => setExpandedId(isOpen ? null : session.id)}
                      className="cursor-pointer shrink-0 flex items-center justify-center rounded-lg hover:bg-[#EFE6DA]"
                      style={{ width: 28, height: 28, border: "none", background: "transparent", color: THEME.inkMuted }}
                    >
                      {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>
                  </div>

                  {isOpen && (
                    <div className="px-3 pb-3 pt-2 flex flex-col gap-2" style={{ borderTop: THEME.divider }}>
                      {summary && (
                        <p style={{ fontFamily: THEME.fontSans, fontSize: 12.5, lineHeight: 1.45, color: THEME.inkSecondary, margin: 0 }}>
                          {summary}
                        </p>
                      )}
                      {groups.map((group) => (
                        <div key={group.tone}>
                          <p
                            style={{
                              fontFamily: THEME.fontSans,
                              fontSize: 10.5,
                              fontWeight: 700,
                              letterSpacing: "0.06em",
                              textTransform: "uppercase",
                              color: THEME.inkMuted,
                              margin: "0 0 4px",
                            }}
                          >
                            {group.tone}
                          </p>
                          <div className="flex flex-col gap-1">
                            {group.texts.map((text, idx) => {
                              const k = `${session.id}-${group.tone}-${idx}`;
                              return (
                                <button
                                  key={k}
                                  type="button"
                                  onClick={() => void copyText(k, text)}
                                  className="cursor-pointer flex items-center justify-between gap-2 text-left rounded-[9px] px-2.5 py-2 transition-colors hover:bg-[#EFE6DA]"
                                  style={{ border: "none", backgroundColor: THEME.bg }}
                                >
                                  <span style={{ fontFamily: THEME.fontSans, fontSize: 13, lineHeight: 1.4, color: THEME.ink, whiteSpace: "pre-wrap" }}>
                                    {text}
                                  </span>
                                  {copiedKey === k ? (
                                    <Check size={13} color={THEME.accent} className="shrink-0" />
                                  ) : (
                                    <Copy size={13} color={THEME.inkMuted} className="shrink-0" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
