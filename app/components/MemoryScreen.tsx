import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router";
import { ArrowUpRight, ChevronLeft, Pencil, Plus, Trash2, User, X } from "lucide-react";
import { getLedger, patchLedger, type LedgerEntry, type LedgerKind } from "../../services/chatApi";
import { useAppContext } from "../app-context";
import { useToast } from "./ui/Toast";

type BusyAction = "save" | "delete" | "clear" | "reload" | null;
type KindFilter = "all" | LedgerKind;

const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "person", label: "People" },
  { id: "preference", label: "Prefs" },
  { id: "event", label: "Events" },
  { id: "shared", label: "Shared" },
  { id: "open", label: "Unresolved" },
  { id: "self", label: "About you" },
];

const KIND_LABELS: Record<LedgerKind, string> = {
  person: "Person",
  preference: "Preference",
  event: "Event",
  shared: "Shared history",
  open: "Unresolved",
  self: "About you",
};

function formatMemoryDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "2-digit" });
}

const SURFACE = "#FDFAF5";
const CARD_SHADOW = "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.03)";
const DISABLED_BG = "#EDE4D7";
const DISABLED_INK = "rgba(26,18,8,0.55)";

const primaryButton = (disabled: boolean, height = 38): CSSProperties => ({
  height,
  borderRadius: 10,
  border: "none",
  backgroundColor: disabled ? DISABLED_BG : "#A8401C",
  color: disabled ? DISABLED_INK : "#FFFFFF",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 13.5,
  fontWeight: 600,
  cursor: disabled ? "default" : "pointer",
});

const secondaryButton = (height = 38): CSSProperties => ({
  height,
  borderRadius: 10,
  border: "1px solid rgba(26,18,8,0.12)",
  backgroundColor: "transparent",
  color: "#1A1208",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 13.5,
  fontWeight: 500,
  cursor: "pointer",
});

type EditorDraft = {
  id?: string;
  text: string;
  label?: string;
  person?: string;
  kind?: LedgerKind | "";
};

export function MemoryScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { updateSettingsCounts } = useAppContext();
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [cap, setCap] = useState(40);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<LedgerEntry | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const busyRef = useRef<BusyAction>(null);

  const load = async ({ silent = false }: { silent?: boolean } = {}): Promise<boolean> => {
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const res = await getLedger();
      if (!Array.isArray(res.entries) || !Number.isInteger(res.revision) || !Number.isInteger(res.cap)) throw new Error("Invalid memory response");
      setEntries(res.entries);
      setRevision(res.revision);
      setCap(res.cap);
      updateSettingsCounts({ memoryCount: res.entries.length, memoryCap: res.cap });
      return true;
    } catch {
      setLoadError("Couldn’t load memory. Try again.");
      return false;
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const isEditorDirty = () => {
    if (!editing) return false;
    if (editing.id) {
      const original = entries.find((entry) => entry.id === editing.id);
      if (!original) return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "" || (editing.person ?? "").trim() !== "";
      return (
        editing.text !== original.text ||
        (editing.label ?? "") !== (original.label ?? "") ||
        (editing.person ?? "") !== (original.person ?? "") ||
        (editing.kind ?? "") !== (original.kind ?? "")
      );
    }
    return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "" || (editing.person ?? "").trim() !== "";
  };

  const resetEditor = () => {
    setEditing(null);
    setEditorError(null);
    setConflict(false);
    setConfirmDiscard(false);
  };

  const closeEditor = () => {
    if (busyRef.current === "save" || busyRef.current === "reload") return;
    resetEditor();
  };

  const requestCloseEditor = () => {
    if (busyRef.current === "save" || busyRef.current === "reload") return;
    if (isEditorDirty()) {
      setConfirmDiscard(true);
      return;
    }
    resetEditor();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (editing) {
        if (busy === "save" || busy === "reload") return;
        if (confirmDiscard) {
          setConfirmDiscard(false);
          return;
        }
        requestCloseEditor();
        return;
      }
      if (confirmDelete) {
        if (busy !== "delete") setConfirmDelete(null);
        return;
      }
      if (confirmClear) {
        if (busy !== "clear") setConfirmClear(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, entries, confirmDelete, confirmClear, busy, confirmDiscard]);

  const openEditor = (next: EditorDraft) => {
    if (busyRef.current) return;
    setEditorError(null);
    setConflict(false);
    setConfirmDiscard(false);
    setEditing({
      ...next,
      label: next.label ?? "",
      person: next.person ?? "",
      kind: next.kind ?? "",
    });
  };

  const save = async () => {
    if (!editing || busyRef.current) return;
    const text = editing.text.trim();
    if (!text || text.length > 250) return;
    busyRef.current = "save";
    setBusy("save");
    setEditorError(null);
    setConfirmDiscard(false);
    try {
      const op = editing.id ? ("edit" as const) : ("add" as const);
      const label = (editing.label ?? "").trim();
      const person = (editing.person ?? "").trim();
      const kind = editing.kind || "";
      const res = await patchLedger({ revision, op, id: editing.id, text, label, person, kind });
      setEntries(res.entries);
      setRevision(res.revision);
      updateSettingsCounts({ memoryCount: res.entries.length });
      setEditing(null);
      setConflict(false);
      toast("Memory saved", "success");
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        if (Array.isArray(e.data.entries)) {
          setEntries(e.data.entries);
          updateSettingsCounts({ memoryCount: e.data.entries.length });
        }
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        // Keep the draft open so it can be reviewed after reloading the latest entries.
      } else if (e?.message === "limit") {
        if (Array.isArray(e?.data?.entries)) {
          setEntries(e.data.entries);
          updateSettingsCounts({ memoryCount: e.data.entries.length });
        }
        if (typeof e?.data?.revision === "number") setRevision(e.data.revision);
        setEditorError(e?.data?.message || "Memory is full. Remove an entry to add another.");
      } else if (e?.message === "not_found") {
        resetEditor();
        const ok = await load();
        if (ok) toast("That memory was already removed. Memory refreshed.", "info");
      } else {
        setEditorError(e?.data?.message || "Couldn’t save. Try again.");
      }
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const reloadLatestForEditor = async () => {
    if (busyRef.current) return;
    busyRef.current = "reload";
    setBusy("reload");
    setEditorError(null);
    try {
      const res = await getLedger();
      if (!Array.isArray(res.entries) || !Number.isInteger(res.revision) || !Number.isInteger(res.cap)) throw new Error("Invalid memory response");
      setEntries(res.entries);
      setRevision(res.revision);
      setCap(res.cap);
      updateSettingsCounts({ memoryCount: res.entries.length, memoryCap: res.cap });
      setConflict(false);
      setConfirmDiscard(false);
      toast("Latest memory loaded. Review your draft and save again.", "info");
    } catch {
      setEditorError("Couldn’t load the latest memory. Try again.");
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const remove = async (entry: LedgerEntry) => {
    if (busyRef.current) return;
    busyRef.current = "delete";
    setBusy("delete");
    try {
      const res = await patchLedger({ revision, op: "delete", id: entry.id });
      setEntries(res.entries);
      setRevision(res.revision);
      updateSettingsCounts({ memoryCount: res.entries.length });
      setConfirmDelete(null);
      setConflict(false);
      toast("Memory deleted", "success");
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        if (Array.isArray(e.data.entries)) {
          setEntries(e.data.entries);
          updateSettingsCounts({ memoryCount: e.data.entries.length });
        }
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        setConfirmDelete(null);
        toast("Memory changed in another chat. Review the latest entries.", "info");
      } else if (e?.message === "not_found") {
        setConfirmDelete(null);
        const ok = await load();
        if (ok) toast("That memory was already removed. Memory refreshed.", "info");
      } else {
        setConfirmDelete(null);
        toast(e?.data?.message || "Couldn’t delete. Try again.", "error");
      }
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const clearAll = async () => {
    if (busyRef.current) return;
    busyRef.current = "clear";
    setBusy("clear");
    try {
      const res = await patchLedger({ revision, op: "clear" });
      setEntries(res.entries);
      setRevision(res.revision);
      updateSettingsCounts({ memoryCount: res.entries.length });
      setConfirmClear(false);
      setConflict(false);
      toast("Memory cleared", "success");
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        if (Array.isArray(e.data.entries)) {
          setEntries(e.data.entries);
          updateSettingsCounts({ memoryCount: e.data.entries.length });
        }
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        setConfirmClear(false);
        toast("Memory changed in another chat. Review the latest entries.", "info");
      } else {
        setConfirmClear(false);
        toast(e?.data?.message || "Couldn’t clear. Try again.", "error");
      }
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const reloadAfterConflict = async () => {
    if (busyRef.current) return;
    busyRef.current = "reload";
    setBusy("reload");
    setConflict(false);
    try {
      const ok = await load({ silent: true });
      if (ok) toast("Latest memory loaded.", "info");
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === "number" && idx > 0) navigate(-1);
    else navigate("/settings", { replace: true });
  };

  const query = filter.trim().toLowerCase();
  const inferredKind = (e: LedgerEntry): LedgerKind => e.kind ?? (e.person ? "person" : "self");
  const visibleEntries = entries.filter((e) => {
    if (kindFilter === "person") {
      if (!e.person && inferredKind(e) !== "person") return false;
    } else if (kindFilter !== "all" && inferredKind(e) !== kindFilter) {
      return false;
    }
    if (!query) return true;
    return [
      e.text,
      e.label,
      e.person,
      e.kind ? KIND_LABELS[e.kind] : undefined,
      e.source === "agent" ? "From Kai" : "Saved by you",
    ].some((field) => field?.toLowerCase().includes(query));
  });
  const peopleGroups = kindFilter === "person"
    ? Object.entries(
        visibleEntries.reduce<Record<string, LedgerEntry[]>>((acc, entry) => {
          const key = entry.person?.trim() || "Other";
          (acc[key] ||= []).push(entry);
          return acc;
        }, {}),
      ).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    : null;
  const atCap = entries.length >= cap;
  const hasAnyStructured = entries.some((e) => e.kind || e.person);

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
    >
      <div
        className="relative z-10 px-3 sm:px-4 max-w-[520px] mx-auto"
        style={{ paddingTop: "calc(10px + env(safe-area-inset-top))" }}
      >
        <header className="flex items-center gap-2.5 mb-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back"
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
              Memory
            </h1>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52" }}>
              Things Kai remembers across your chats
            </p>
          </div>
        </header>

        {conflict && !editing && (
          <div
            role="alert"
            className="mt-2.5 flex items-center gap-2.5 px-3 py-2 rounded-[11px]"
            style={{
              backgroundColor: "#FEF3E2",
              boxShadow: "0 0 0 1px rgba(212,168,83,0.35)",
              fontFamily: "'DM Sans', sans-serif",
            }}
          >
            <p className="flex-1" style={{ fontSize: 12.5, lineHeight: 1.4, color: "#7A5400", margin: 0 }}>
              Memory changed in another chat. Review the latest entries and try again.
            </p>
            <button
              type="button"
              onClick={() => void reloadAfterConflict()}
              disabled={busy !== null}
              className="cursor-pointer shrink-0 rounded-[8px] text-[12px] font-semibold"
              style={{
                height: 30,
                padding: "0 11px",
                border: "1px solid rgba(212,168,83,0.5)",
                backgroundColor: SURFACE,
                color: "#7A5400",
                fontFamily: "'DM Sans', sans-serif",
                opacity: busy === "reload" ? 0.7 : 1,
              }}
            >
              {busy === "reload" ? "Reloading…" : "Reload"}
            </button>
          </div>
        )}

        {loading ? (
          <div className="mt-3 flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="animate-pulse"
                style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW, padding: "10px 12px" }}
              >
                <div
                  style={{
                    width: 64,
                    height: 8,
                    borderRadius: 999,
                    backgroundColor: "#EAE1D4",
                    marginBottom: 8,
                  }}
                />
                <div
                  style={{
                    width: i === 1 ? "70%" : "92%",
                    height: 10,
                    borderRadius: 999,
                    backgroundColor: "#EAE1D4",
                  }}
                />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="mt-3 px-4 py-5 text-center"
            style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "#1A1208" }}>{loadError}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="cursor-pointer mt-2.5"
              style={{ ...primaryButton(false, 36), padding: "0 18px" }}
            >
              Retry
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div
            className="mt-3 text-center"
            style={{
              backgroundColor: SURFACE,
              borderRadius: 12,
              border: "1px dashed rgba(26,18,8,0.18)",
              padding: "22px 16px",
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>
              No saved memories yet
            </p>
            <p
              className="mt-1"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.45, color: "#6B5E52" }}
            >
              People, dates, preferences, and details Kai learns will show up here.
            </p>
            <button
              type="button"
              onClick={() => openEditor({ text: "" })}
              className="cursor-pointer mt-3 inline-flex items-center gap-1.5"
              style={{ ...primaryButton(false, 36), padding: "0 16px" }}
            >
              <Plus size={14} /> Add memory
            </button>
          </div>
        ) : (
          <>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => openEditor({ text: "" })}
                disabled={atCap || busy !== null}
                className="cursor-pointer inline-flex items-center gap-1.5 active:scale-[0.98]"
                style={{ ...primaryButton(atCap || busy !== null, 34), padding: "0 13px", fontSize: 12.5 }}
              >
                <Plus size={14} /> Add memory
              </button>
              <div className="flex items-center gap-1">
                <span
                  style={{
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: 11,
                    color: "#6B5E52",
                    marginRight: 4,
                  }}
                >
                  {entries.length}/{cap}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (!busyRef.current) setConfirmClear(true);
                  }}
                  disabled={busy !== null || !!query}
                  className="cursor-pointer disabled:opacity-40 rounded-[8px] transition-colors hover:bg-[#EFE6DA]"
                  style={{
                    height: 32,
                    padding: "0 10px",
                    border: "none",
                    background: "transparent",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: busy !== null ? "rgba(26,18,8,0.35)" : "rgba(26,18,8,0.6)",
                  }}
                >
                  Clear all
                </button>
              </div>
            </div>
            {atCap && (
              <p
                className="mt-1.5 px-1"
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, lineHeight: 1.4, color: "#7A5400" }}
              >
                Memory is full. Remove an entry to add another.
              </p>
            )}
            {(entries.length >= 4 || filter) && (
              <input
                type="search"
                aria-label="Search memories"
                placeholder="Search names, people, or details…"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                className="mt-2.5 w-full rounded-[10px] bg-[#FDFAF5] px-3 h-9 text-[13.5px] text-[#1A1208] placeholder:text-[#79695D] outline-none focus:shadow-[0_0_0_1.5px_rgba(168,64,28,0.45)]"
                style={{ boxShadow: "0 0 0 1px rgba(26,18,8,0.1)" }}
              />
            )}
            {(hasAnyStructured || kindFilter !== "all") && (
              <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {KIND_FILTERS.map((f) => {
                  const active = kindFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setKindFilter(f.id)}
                      className="cursor-pointer shrink-0 transition-colors active:scale-[0.97]"
                      style={{
                        height: 26,
                        padding: "0 10px",
                        borderRadius: 7,
                        border: "none",
                        backgroundColor: active ? "#1A1208" : "#FDFAF5",
                        color: active ? "#FDFAF5" : "#56483C",
                        boxShadow: active ? "none" : "0 0 0 1px rgba(26,18,8,0.09)",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="mt-2.5 flex flex-col gap-1.5">
              {!visibleEntries.length && (
                <p role="status" className="px-1 py-4 text-[13px] text-[#6B5E52]">
                  No matching memories.{" "}
                  <button
                    type="button"
                    className="cursor-pointer text-[#A8401C] font-semibold"
                    style={{ background: "none", border: "none", padding: 0 }}
                    onClick={() => {
                      setFilter("");
                      setKindFilter("all");
                    }}
                  >
                    Reset filters
                  </button>
                </p>
              )}
              {peopleGroups ? peopleGroups.map(([personName, groupEntries]) => (
                <section
                  key={personName}
                  style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW, overflow: "hidden" }}
                >
                  <div
                    className="flex items-center justify-between px-3 py-2"
                    style={{ borderBottom: "1px solid rgba(26,18,8,0.06)", backgroundColor: "#FBF6EE" }}
                  >
                    <span className="inline-flex items-center gap-1.5" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 700, color: "#1A1208" }}>
                      <User size={13} strokeWidth={2.2} color="#9E3B1A" />
                      {personName}
                    </span>
                    <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#746354" }}>
                      {groupEntries.length} {groupEntries.length === 1 ? "note" : "notes"}
                    </span>
                  </div>
                  <div className="divide-y divide-[rgba(26,18,8,0.05)]">
                    {groupEntries.map((e) => {
                      const dateLabel = formatMemoryDate(e.updatedAt || e.createdAt);
                      return (
                        <div key={e.id} className="flex items-start gap-2 px-3 py-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                              {e.kind && e.kind !== "person" && (
                                <span style={{ padding: "1px 6px", borderRadius: 6, backgroundColor: "rgba(26,18,8,0.05)", color: "#56483C", fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 500 }}>
                                  {KIND_LABELS[e.kind]}
                                </span>
                              )}
                              {e.label && (
                                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, fontWeight: 600, color: "#56483C" }}>{e.label}</span>
                              )}
                              {dateLabel && (
                                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10.5, color: "#746354" }}>{dateLabel}</span>
                              )}
                              {e.sourceThreadId && (
                                <button
                                  type="button"
                                  onClick={() => navigate(`/chat/${e.sourceThreadId}`)}
                                  className="cursor-pointer inline-flex items-center gap-0.5 hover:underline"
                                  style={{ background: "none", border: "none", padding: 0, fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 600, color: "#A8401C" }}
                                >
                                  Chat <ArrowUpRight size={10} strokeWidth={2.3} />
                                </button>
                              )}
                            </div>
                            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, lineHeight: 1.45, color: "#1A1208", margin: 0, overflowWrap: "anywhere" }}>
                              {e.text}
                            </p>
                          </div>
                          <div className="flex items-center shrink-0">
                            <button
                              type="button"
                              aria-label="Edit memory"
                              disabled={busy !== null}
                              onClick={() => openEditor({ id: e.id, text: e.text, label: e.label, person: e.person, kind: e.kind ?? "" })}
                              className="cursor-pointer flex items-center justify-center rounded-md hover:bg-[#EFE6DA]"
                              style={{ width: 28, height: 28, border: "none", background: "transparent", color: "#6B5E52" }}
                            >
                              <Pencil size={13} />
                            </button>
                            <button
                              type="button"
                              aria-label="Delete memory"
                              disabled={busy !== null}
                              onClick={() => setConfirmDelete(e)}
                              className="cursor-pointer flex items-center justify-center rounded-md hover:bg-[#FCECE8]"
                              style={{ width: 28, height: 28, border: "none", background: "transparent", color: "#9E3B1A" }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )) : visibleEntries.map((e) => {
                const dateLabel = formatMemoryDate(e.updatedAt || e.createdAt);
                const sourceLabel = e.source === "agent" ? "Kai" : "You";
                return (
                  <div
                    key={e.id}
                    style={{ backgroundColor: SURFACE, borderRadius: 12, boxShadow: CARD_SHADOW, padding: "9px 8px 9px 11px" }}
                  >
                    <div className="flex items-start gap-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          {e.person && (
                            <span
                              className="inline-flex items-center gap-1"
                              style={{
                                padding: "1px 6px",
                                borderRadius: 6,
                                backgroundColor: "#F5E8E0",
                                color: "#9E3B1A",
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 10.5,
                                fontWeight: 600,
                              }}
                            >
                              <User size={10} strokeWidth={2.2} />
                              {e.person}
                            </span>
                          )}
                          {e.kind && e.kind !== "person" && (
                            <span
                              style={{
                                padding: "1px 6px",
                                borderRadius: 6,
                                backgroundColor: "rgba(26,18,8,0.05)",
                                color: "#56483C",
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 10.5,
                                fontWeight: 500,
                              }}
                            >
                              {KIND_LABELS[e.kind]}
                            </span>
                          )}
                          {e.label && (
                            <span
                              style={{
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 11,
                                fontWeight: 600,
                                color: "#56483C",
                              }}
                            >
                              {e.label}
                            </span>
                          )}
                          <span
                            style={{
                              fontFamily: "'JetBrains Mono', monospace",
                              fontSize: 11,
                              color: "#746354",
                            }}
                          >
                            {dateLabel ? `${dateLabel} · ${sourceLabel}` : sourceLabel}
                          </span>
                          {e.sourceThreadId && (
                            <button
                              type="button"
                              onClick={() => navigate(`/chat/${e.sourceThreadId}`)}
                              className="cursor-pointer inline-flex items-center gap-0.5 hover:underline"
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                fontFamily: "'DM Sans', sans-serif",
                                fontSize: 10.5,
                                fontWeight: 600,
                                color: "#A8401C",
                              }}
                            >
                              Chat <ArrowUpRight size={10} strokeWidth={2.3} />
                            </button>
                          )}
                        </div>
                        <p
                          style={{
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 13.5,
                            color: "#1A1208",
                            lineHeight: 1.44,
                            overflowWrap: "anywhere",
                            margin: 0,
                          }}
                        >
                          {e.text}
                        </p>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0" style={{ marginTop: -2 }}>
                        <button
                          type="button"
                          onClick={() => openEditor({ id: e.id, text: e.text, label: e.label, person: e.person, kind: e.kind ?? "" })}
                          aria-label={`Edit memory ${e.text.slice(0, 30)}`}
                          title="Edit"
                          className="cursor-pointer flex items-center justify-center rounded-lg transition-colors hover:bg-[#EFE6DA]"
                          style={{ width: 30, height: 30, border: "none", background: "none", color: "#6B5E52" }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!busyRef.current) setConfirmDelete(e);
                          }}
                          aria-label={`Delete memory ${e.text.slice(0, 30)}`}
                          title="Delete"
                          className="cursor-pointer flex items-center justify-center rounded-lg transition-colors hover:bg-[#F5E8E0]"
                          style={{ width: 30, height: 30, border: "none", background: "none", color: "#A8401C" }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {editing && (
          <div
            className="items-end sm:items-center"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              backgroundColor: "rgba(26,18,8,0.45)",
              display: "flex",
              justifyContent: "center",
              padding: "calc(12px + env(safe-area-inset-top)) 12px calc(12px + env(safe-area-inset-bottom))",
            }}
            onClick={requestCloseEditor}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="memory-editor-title"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxWidth: 400,
                maxHeight: "calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 24px)",
                overflowY: "auto",
                overscrollBehavior: "contain",
                backgroundColor: SURFACE,
                borderRadius: 16,
                padding: 16,
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 16px 48px rgba(26,18,8,0.2)",
              }}
            >
              <div className="flex items-center justify-between">
                <h3
                  id="memory-editor-title"
                  style={{
                    fontFamily: "'Cormorant Garamond', Georgia, serif",
                    fontSize: 23,
                    fontWeight: 700,
                    lineHeight: 1.1,
                    letterSpacing: "-0.02em",
                    color: "#1A1208",
                  }}
                >
                  {editing.id ? "Edit memory" : "Add memory"}
                </h3>
                <button
                  type="button"
                  onClick={requestCloseEditor}
                  disabled={busy === "save" || busy === "reload"}
                  aria-label="Close editor"
                  className="cursor-pointer flex items-center justify-center rounded-lg transition-colors hover:bg-[#F3EBDF]"
                  style={{
                    width: 32,
                    height: 32,
                    border: "none",
                    background: "none",
                    color: "rgba(26,18,8,0.6)",
                  }}
                >
                  <X size={16} />
                </button>
              </div>

              {confirmDiscard && (
                <div
                  className="mt-2.5 rounded-[10px] px-3 py-2"
                  style={{ backgroundColor: "#F5E8E0", border: "1px solid rgba(200,82,42,0.2)" }}
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", margin: 0 }}>
                    Discard unsaved changes?
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDiscard(false)}
                      disabled={busy === "save"}
                      className="cursor-pointer flex-1 rounded-[8px] text-[12.5px] font-medium"
                      style={{
                        height: 32,
                        border: "1px solid #E8E0D4",
                        backgroundColor: SURFACE,
                        color: "#1A1208",
                        fontFamily: "'DM Sans', sans-serif",
                      }}
                    >
                      Keep editing
                    </button>
                    <button
                      type="button"
                      onClick={closeEditor}
                      disabled={busy === "save"}
                      className="cursor-pointer flex-1 rounded-[8px] text-[12.5px] font-semibold"
                      style={{
                        height: 32,
                        border: "none",
                        backgroundColor: "#A8401C",
                        color: "#FFFFFF",
                        fontFamily: "'DM Sans', sans-serif",
                      }}
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              <label htmlFor="memory-text" className="sr-only">
                Memory text
              </label>
              <textarea
                id="memory-text"
                value={editing.text}
                onChange={(e) => {
                  setEditing({ ...editing, text: e.target.value.slice(0, 250) });
                  if (confirmDiscard) setConfirmDiscard(false);
                }}
                rows={3}
                placeholder="What should Kai remember?"
                style={{
                  width: "100%",
                  marginTop: 10,
                  borderRadius: 10,
                  border: "1px solid rgba(26,18,8,0.12)",
                  padding: "9px 11px",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  lineHeight: 1.45,
                  color: "#1A1208",
                  backgroundColor: "#FFFFFF",
                  resize: "vertical",
                }}
              />
              <div className="flex items-center justify-end mt-0.5">
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10.5, color: "#6B5E52" }}>
                  {editing.text.length}/250
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 mt-2">
                <div>
                  <label
                    htmlFor="memory-kind"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52", display: "block" }}
                  >
                    Category
                  </label>
                  <select
                    id="memory-kind"
                    value={editing.kind ?? ""}
                    onChange={(e) => {
                      setEditing({ ...editing, kind: (e.target.value as LedgerKind | "") });
                      if (confirmDiscard) setConfirmDiscard(false);
                    }}
                    style={{
                      width: "100%",
                      marginTop: 3,
                      height: 36,
                      borderRadius: 9,
                      border: "1px solid rgba(26,18,8,0.12)",
                      padding: "0 8px",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      backgroundColor: "#FFFFFF",
                      color: "#1A1208",
                    }}
                  >
                    <option value="">Auto</option>
                    <option value="person">Person</option>
                    <option value="preference">Preference</option>
                    <option value="event">Event</option>
                    <option value="shared">Shared history</option>
                    <option value="open">Unresolved</option>
                    <option value="self">About you</option>
                  </select>
                  {editing.kind === "shared" && <p className="mt-1 text-xs text-[#6B5E52]">Only things you both know. Add a name so Kai can reference this when drafting for them.</p>}
                  {editing.kind === "open" && <p className="mt-1 text-xs text-[#6B5E52]">Kai won’t assume how this turned out.</p>}
                </div>
                <div>
                  <label
                    htmlFor="memory-person"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 600, color: "#6B5E52", display: "block" }}
                  >
                    Person (optional)
                  </label>
                  <input
                    id="memory-person"
                    value={editing.person ?? ""}
                    placeholder="e.g., Maya"
                    onChange={(e) => {
                      setEditing({ ...editing, person: e.target.value.slice(0, 40) });
                      if (confirmDiscard) setConfirmDiscard(false);
                    }}
                    style={{
                      width: "100%",
                      marginTop: 3,
                      height: 36,
                      borderRadius: 9,
                      border: "1px solid rgba(26,18,8,0.12)",
                      padding: "0 10px",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      backgroundColor: "#FFFFFF",
                      color: "#1A1208",
                    }}
                  />
                </div>
              </div>

              <label
                htmlFor="memory-label"
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "#6B5E52",
                  marginTop: 8,
                  display: "block",
                }}
              >
                Label (optional)
              </label>
              <input
                id="memory-label"
                value={editing.label ?? ""}
                onChange={(e) => {
                  setEditing({ ...editing, label: e.target.value.slice(0, 60) });
                  if (confirmDiscard) setConfirmDiscard(false);
                }}
                style={{
                  width: "100%",
                  marginTop: 3,
                  height: 36,
                  borderRadius: 9,
                  border: "1px solid rgba(26,18,8,0.12)",
                  padding: "0 10px",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13,
                  backgroundColor: "#FFFFFF",
                  color: "#1A1208",
                }}
              />

              {conflict && (
                <div
                  role="alert"
                  className="mt-3 rounded-xl px-3 py-2.5"
                  style={{ backgroundColor: "#FEF3E2", border: "1px solid rgba(212,168,83,0.35)" }}
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, lineHeight: 1.45, color: "#7A5400" }}>
                    Memory changed in another chat. Reload the latest version to review it with your draft, or discard
                    your draft.
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={busy === "save" || busy === "reload"}
                      onClick={() => void reloadLatestForEditor()}
                      className="cursor-pointer flex-1 rounded-full text-[13px] font-semibold"
                      style={{
                        minHeight: 40,
                        border: "none",
                        backgroundColor: busy === "reload" ? DISABLED_BG : "#A8401C",
                        color: busy === "reload" ? DISABLED_INK : "#FFFFFF",
                        fontFamily: "'DM Sans', sans-serif",
                      }}
                    >
                      {busy === "reload" ? "Reloading…" : "Reload latest"}
                    </button>
                    <button
                      type="button"
                      disabled={busy === "save" || busy === "reload"}
                      onClick={closeEditor}
                      className="cursor-pointer flex-1 rounded-full text-[13px] font-semibold"
                      style={{
                        minHeight: 40,
                        border: "1px solid rgba(168,64,28,0.28)",
                        backgroundColor: SURFACE,
                        color: "#A8401C",
                        fontFamily: "'DM Sans', sans-serif",
                      }}
                    >
                      Discard draft
                    </button>
                  </div>
                </div>
              )}
              {editorError && (
                <p
                  role="alert"
                  className="mt-3 rounded-xl px-3 py-2.5"
                  style={{
                    backgroundColor: "#FDF0F0",
                    border: "1px solid rgba(168,64,28,0.25)",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
                    lineHeight: 1.45,
                    color: "#A8401C",
                  }}
                >
                  {editorError}
                </p>
              )}

              <button
                type="button"
                onClick={() => void save()}
                disabled={!editing.text.trim() || busy === "save" || busy === "reload"}
                className="cursor-pointer w-full mt-3.5"
                style={primaryButton(!editing.text.trim() || busy === "save" || busy === "reload", 40)}
              >
                {busy === "save" ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              backgroundColor: "rgba(26,18,8,0.45)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "16px 16px calc(16px + env(safe-area-inset-bottom))",
            }}
            onClick={() => {
              if (busy !== "delete") setConfirmDelete(null);
            }}
          >
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="memory-delete-title"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxWidth: 360,
                maxHeight: "calc(100dvh - 32px)",
                overflowY: "auto",
                backgroundColor: SURFACE,
                borderRadius: 16,
                padding: 18,
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 16px 48px rgba(26,18,8,0.2)",
              }}
            >
              <h3
                id="memory-delete-title"
                style={{ fontFamily: "'Cormorant Garamond', Georgia, serif", fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", color: "#1A1208" }}
              >
                Delete this memory?
              </h3>
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13.5,
                  lineHeight: 1.45,
                  color: "rgba(26,18,8,0.62)",
                  marginTop: 6,
                }}
              >
                “{confirmDelete.text}”
              </p>
              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  autoFocus
                  disabled={busy === "delete"}
                  onClick={() => setConfirmDelete(null)}
                  className="cursor-pointer flex-1"
                  style={secondaryButton(38)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy === "delete"}
                  onClick={() => void remove(confirmDelete)}
                  className="cursor-pointer flex-1"
                  style={primaryButton(busy === "delete", 38)}
                >
                  {busy === "delete" ? "Deleting…" : "Delete"}
                </button>
              </div>
            </div>
          </div>
        )}

        {confirmClear && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 80,
              backgroundColor: "rgba(26,18,8,0.45)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "16px 16px calc(16px + env(safe-area-inset-bottom))",
            }}
            onClick={() => {
              if (busy !== "clear") setConfirmClear(false);
            }}
          >
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="memory-clear-title"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxWidth: 360,
                backgroundColor: SURFACE,
                borderRadius: 16,
                padding: 18,
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 16px 48px rgba(26,18,8,0.2)",
              }}
            >
              <h3
                id="memory-clear-title"
                style={{ fontFamily: "'Cormorant Garamond', Georgia, serif", fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", color: "#1A1208" }}
              >
                Clear all memory?
              </h3>
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 13.5,
                  lineHeight: 1.45,
                  color: "rgba(26,18,8,0.62)",
                  marginTop: 6,
                }}
              >
                This removes all saved memories. Your chats and voice profile stay.
              </p>
              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  autoFocus
                  disabled={busy === "clear"}
                  onClick={() => setConfirmClear(false)}
                  className="cursor-pointer flex-1"
                  style={secondaryButton(38)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy === "clear"}
                  onClick={() => void clearAll()}
                  className="cursor-pointer flex-1"
                  style={primaryButton(busy === "clear", 38)}
                >
                  {busy === "clear" ? "Clearing…" : "Clear all"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
