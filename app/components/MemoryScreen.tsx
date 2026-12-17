import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router";
import { ChevronLeft, Pencil, Plus, Trash2, X } from "lucide-react";
import { getLedger, patchLedger, type LedgerEntry } from "../../services/chatApi";
import { useAppContext } from "../app-context";
import { useToast } from "./ui/Toast";

type BusyAction = "save" | "delete" | "clear" | "reload" | null;

const SURFACE = "#FDFAF5";
const CARD_BORDER = "1px solid rgba(26,18,8,0.09)";
const DISABLED_BG = "#EDE4D7";
const DISABLED_INK = "rgba(26,18,8,0.55)";

const primaryButton = (disabled: boolean, height = 48): CSSProperties => ({
  height,
  borderRadius: 999,
  border: "none",
  backgroundColor: disabled ? DISABLED_BG : "#A8401C",
  color: disabled ? DISABLED_INK : "#FFFFFF",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  fontWeight: 600,
  cursor: disabled ? "default" : "pointer",
});

const secondaryButton = (height = 48): CSSProperties => ({
  height,
  borderRadius: 999,
  border: "1px solid #E8E0D4",
  backgroundColor: "transparent",
  color: "#1A1208",
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 14,
  fontWeight: 600,
  cursor: "pointer",
});

export function MemoryScreen() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { updateSettingsCounts } = useAppContext();
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [revision, setRevision] = useState(0);
  const [cap, setCap] = useState(40);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id?: string; text: string; label?: string } | null>(null);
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
      if (!original) return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "";
      return editing.text !== original.text || (editing.label ?? "") !== (original.label ?? "");
    }
    return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "";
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

  const openEditor = (next: { id?: string; text: string; label?: string }) => {
    if (busyRef.current) return;
    setEditorError(null);
    setConflict(false);
    setConfirmDiscard(false);
    setEditing({ ...next, label: next.label ?? "" });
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
      const res = await patchLedger({ revision, op, id: editing.id, text, label });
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

  const atCap = entries.length >= cap;

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(84px + env(safe-area-inset-bottom))" }}
    >
      <div
        className="relative z-10 px-4 sm:px-5 max-w-[540px] mx-auto"
        style={{ paddingTop: "calc(16px + env(safe-area-inset-top))" }}
      >
        <header className="flex items-center gap-3 mb-2">
          <button
            type="button"
            onClick={goBack}
            aria-label="Back"
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: SURFACE, border: "1px solid #E8E0D4" }}
          >
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <div className="min-w-0">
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
              Memory
            </h1>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.52)" }}>
              Things Kai remembers across your chats
            </p>
          </div>
        </header>

        {conflict && !editing && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-3 px-3.5 py-2.5 rounded-xl"
            style={{
              backgroundColor: "#FEF3E2",
              border: "1px solid rgba(212,168,83,0.35)",
              fontFamily: "'DM Sans', sans-serif",
            }}
          >
            <p className="flex-1" style={{ fontSize: 13, lineHeight: 1.4, color: "#7A5400" }}>
              Memory changed in another chat. Review the latest entries and try again.
            </p>
            <button
              type="button"
              onClick={() => void reloadAfterConflict()}
              disabled={busy !== null}
              className="cursor-pointer shrink-0 rounded-full text-xs font-semibold"
              style={{
                minHeight: 36,
                padding: "0 14px",
                border: "1px solid rgba(212,168,83,0.5)",
                backgroundColor: SURFACE,
                color: "#7A5400",
                fontFamily: "'DM Sans', sans-serif",
                opacity: busy === "reload" ? 0.7 : 1,
              }}
            >
              {busy === "reload" ? "Reloading…" : "Reload latest"}
            </button>
          </div>
        )}

        {loading ? (
          <div className="mt-4 flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="animate-pulse"
                style={{ backgroundColor: SURFACE, borderRadius: 16, border: CARD_BORDER, padding: "14px" }}
              >
                <div
                  style={{
                    width: 68,
                    height: 9,
                    borderRadius: 999,
                    backgroundColor: "#EAE1D4",
                    marginBottom: i === 1 ? 12 : 8,
                  }}
                />
                <div
                  style={{
                    width: i === 1 ? "72%" : "94%",
                    height: 11,
                    borderRadius: 999,
                    backgroundColor: "#EAE1D4",
                  }}
                />
                {i !== 1 && (
                  <div
                    style={{
                      width: "58%",
                      height: 11,
                      borderRadius: 999,
                      backgroundColor: "#EAE1D4",
                      marginTop: 8,
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="mt-4 px-5 py-6 text-center"
            style={{ backgroundColor: SURFACE, borderRadius: 16, border: CARD_BORDER }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>{loadError}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="cursor-pointer mt-3"
              style={{ ...primaryButton(false, 44), padding: "0 20px" }}
            >
              Retry
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div
            className="mt-4 text-center"
            style={{
              backgroundColor: SURFACE,
              borderRadius: 16,
              border: "1px dashed rgba(26,18,8,0.16)",
              padding: "28px 18px",
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, color: "#1A1208" }}>
              No saved memories yet
            </p>
            <p
              className="mt-1.5"
              style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.5, color: "rgba(26,18,8,0.55)" }}
            >
              Names, dates, and details you ask Kai to remember will show up here.
            </p>
            <button
              type="button"
              onClick={() => openEditor({ text: "" })}
              className="cursor-pointer mt-4 inline-flex items-center gap-1.5"
              style={{ ...primaryButton(false, 44), padding: "0 20px" }}
            >
              <Plus size={16} /> Add memory
            </button>
          </div>
        ) : (
          <>
            <div className="mt-4 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => openEditor({ text: "" })}
                disabled={atCap || busy !== null}
                className="cursor-pointer inline-flex items-center gap-1.5"
                style={{ ...primaryButton(atCap || busy !== null, 40), padding: "0 16px", fontSize: 13 }}
              >
                <Plus size={15} /> Add memory
              </button>
              <div className="flex items-center gap-1">
                <span
                  style={{
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: 11.5,
                    color: "rgba(26,18,8,0.45)",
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
                  disabled={busy !== null}
                  className="cursor-pointer rounded-full transition-colors hover:bg-[#EFE6DA]"
                  style={{
                    height: 40,
                    padding: "0 12px",
                    border: "none",
                    background: "transparent",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 13,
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
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "#7A5400" }}
              >
                Memory is full. Remove an entry to add another.
              </p>
            )}
            <div className="mt-3 flex flex-col gap-2">
              {entries.map((e) => {
                const meta =
                  e.source === "agent" ? (e.label ? `${e.label} · From Kai` : "From Kai") : e.label;
                return (
                  <div
                    key={e.id}
                    style={{ backgroundColor: SURFACE, borderRadius: 16, border: CARD_BORDER, padding: "12px 10px 12px 14px" }}
                  >
                    <div className="flex items-start gap-1">
                      <div className="min-w-0 flex-1">
                        {meta && (
                          <p
                            style={{
                              fontFamily: "'DM Sans', sans-serif",
                              fontSize: 11.5,
                              fontWeight: 500,
                              color: "rgba(26,18,8,0.46)",
                              marginBottom: 3,
                            }}
                          >
                            {meta}
                          </p>
                        )}
                        <p
                          style={{
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 14.5,
                            color: "#1A1208",
                            lineHeight: 1.5,
                            overflowWrap: "anywhere",
                            margin: 0,
                          }}
                        >
                          {e.text}
                        </p>
                      </div>
                      <div className="flex items-center shrink-0" style={{ marginTop: -8, marginRight: -2 }}>
                        <button
                          type="button"
                          onClick={() => openEditor({ id: e.id, text: e.text, label: e.label })}
                          aria-label={`Edit memory ${e.text.slice(0, 30)}`}
                          title="Edit"
                          className="cursor-pointer flex items-center justify-center"
                          style={{ width: 44, height: 44, border: "none", background: "none", color: "rgba(26,18,8,0.5)" }}
                        >
                          <span
                            className="flex items-center justify-center rounded-lg transition-colors hover:bg-[#EFE6DA]"
                            style={{ width: 32, height: 32 }}
                          >
                            <Pencil size={14} />
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!busyRef.current) setConfirmDelete(e);
                          }}
                          aria-label={`Delete memory ${e.text.slice(0, 30)}`}
                          title="Delete"
                          className="cursor-pointer flex items-center justify-center"
                          style={{ width: 44, height: 44, border: "none", background: "none", color: "#A8401C" }}
                        >
                          <span
                            className="flex items-center justify-center rounded-lg transition-colors hover:bg-[#F5E8E0]"
                            style={{ width: 32, height: 32 }}
                          >
                            <Trash2 size={14} />
                          </span>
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
              padding: "calc(12px + env(safe-area-inset-top)) 16px calc(12px + env(safe-area-inset-bottom))",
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
                borderRadius: 20,
                padding: 20,
              }}
            >
              <div className="flex items-center justify-between">
                <h3
                  id="memory-editor-title"
                  style={{
                    fontFamily: "'Cormorant Garamond', Georgia, serif",
                    fontSize: 26,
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
                  className="cursor-pointer flex items-center justify-center rounded-full transition-colors hover:bg-[#F3EBDF]"
                  style={{
                    width: 40,
                    height: 40,
                    border: "none",
                    background: "none",
                    color: "rgba(26,18,8,0.6)",
                    marginRight: -6,
                  }}
                >
                  <X size={18} />
                </button>
              </div>

              {confirmDiscard && (
                <div
                  className="mt-3 rounded-xl px-3 py-2.5"
                  style={{ backgroundColor: "#F5E8E0", border: "1px solid rgba(200,82,42,0.2)" }}
                >
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>
                    Discard unsaved changes?
                  </p>
                  <p
                    className="mt-0.5"
                    style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "rgba(26,18,8,0.6)" }}
                  >
                    Your draft won’t be saved.
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDiscard(false)}
                      disabled={busy === "save"}
                      className="cursor-pointer flex-1 rounded-full text-[13px] font-medium"
                      style={{
                        minHeight: 40,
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
                      className="cursor-pointer flex-1 rounded-full text-[13px] font-semibold"
                      style={{
                        minHeight: 40,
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
                style={{
                  width: "100%",
                  marginTop: 12,
                  borderRadius: 12,
                  border: "1px solid #E8E0D4",
                  padding: 12,
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 15,
                  lineHeight: 1.5,
                  color: "#1A1208",
                  backgroundColor: "#FFFFFF",
                  resize: "vertical",
                }}
              />
              <div className="flex items-center justify-between mt-1">
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.45)" }}>
                  {editing.text.length} / 250
                </span>
              </div>
              <label
                htmlFor="memory-label"
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12,
                  fontWeight: 500,
                  color: "rgba(26,18,8,0.55)",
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
                  marginTop: 4,
                  height: 44,
                  borderRadius: 10,
                  border: "1px solid #E8E0D4",
                  padding: "0 12px",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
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
                className="cursor-pointer w-full mt-4"
                style={primaryButton(!editing.text.trim() || busy === "save" || busy === "reload", 48)}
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
              padding: "20px 20px calc(20px + env(safe-area-inset-bottom))",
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
                maxWidth: 380,
                maxHeight: "calc(100dvh - 40px)",
                overflowY: "auto",
                backgroundColor: SURFACE,
                borderRadius: 20,
                padding: 20,
              }}
            >
              <h3
                id="memory-delete-title"
                style={{ fontFamily: "'Cormorant Garamond', Georgia, serif", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", color: "#1A1208" }}
              >
                Delete this memory?
              </h3>
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  lineHeight: 1.5,
                  color: "rgba(26,18,8,0.6)",
                  marginTop: 8,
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
                  style={secondaryButton(48)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy === "delete"}
                  onClick={() => void remove(confirmDelete)}
                  className="cursor-pointer flex-1"
                  style={primaryButton(busy === "delete", 48)}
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
              padding: "20px 20px calc(20px + env(safe-area-inset-bottom))",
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
              style={{ width: "100%", maxWidth: 380, backgroundColor: SURFACE, borderRadius: 20, padding: 20 }}
            >
              <h3
                id="memory-clear-title"
                style={{ fontFamily: "'Cormorant Garamond', Georgia, serif", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", color: "#1A1208" }}
              >
                Clear all memory?
              </h3>
              <p
                style={{
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  lineHeight: 1.5,
                  color: "rgba(26,18,8,0.6)",
                  marginTop: 8,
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
                  style={secondaryButton(48)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy === "clear"}
                  onClick={() => void clearAll()}
                  className="cursor-pointer flex-1"
                  style={primaryButton(busy === "clear", 48)}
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
