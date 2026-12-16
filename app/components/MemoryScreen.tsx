import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ChevronLeft, Pencil, Plus, Trash2, X } from "lucide-react";
import { getLedger, patchLedger, type LedgerEntry } from "../../services/chatApi";

type Notice = { text: string; tone: "success" | "error" };
type BusyAction = "save" | "delete" | "clear" | null;

export function MemoryScreen() {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [revision, setRevision] = useState(0);
  const [cap, setCap] = useState(40);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id?: string; text: string; label?: string } | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<LedgerEntry | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const busyRef = useRef<BusyAction>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await getLedger();
      setEntries(res.entries);
      setRevision(res.revision);
      setCap(res.cap);
    } catch {
      setLoadError("Couldn’t load memory. Try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const isEditorDirty = () => {
    if (!editing) return false;
    if (editing.id) {
      const original = entries.find((entry) => entry.id === editing.id);
      if (!original) return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "";
      return editing.text !== original.text || (editing.label ?? "") !== (original.label ?? "");
    }
    return editing.text.trim() !== "" || (editing.label ?? "").trim() !== "";
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (editing) {
        if (busy === "save") return;
        if (!isEditorDirty()) {
          setEditing(null);
          setEditorError(null);
        }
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
  }, [editing, entries, confirmDelete, confirmClear, busy]);

  const openEditor = (next: { id?: string; text: string; label?: string }) => {
    if (busyRef.current) return;
    setNotice(null);
    setEditorError(null);
    setConflict(false);
    setEditing({ ...next, label: next.label ?? "" });
  };

  const closeEditor = () => {
    if (busyRef.current === "save") return;
    setEditing(null);
    setEditorError(null);
  };

  const save = async () => {
    if (!editing || busyRef.current) return;
    const text = editing.text.trim();
    if (!text || text.length > 250) return;
    busyRef.current = "save";
    setBusy("save");
    setNotice(null);
    setEditorError(null);
    try {
      const op = editing.id ? "edit" as const : "add" as const;
      const label = (editing.label ?? "").trim();
      const res = await patchLedger({ revision, op, id: editing.id, text, label });
      setEntries(res.entries);
      setRevision(res.revision);
      setEditing(null);
      setConflict(false);
      setNotice({ text: "Memory saved", tone: "success" });
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        setEntries(e.data.entries || []);
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        // retain draft
      } else if (e?.message === "limit") {
        if (Array.isArray(e?.data?.entries)) setEntries(e.data.entries);
        if (typeof e?.data?.revision === "number") setRevision(e.data.revision);
        setEditorError(e?.data?.message || "Memory is full. Remove an entry to add another.");
      } else if (e?.message === "not_found") {
        setEditing(null);
        setConflict(false);
        await load();
        setNotice({ text: "That memory was already removed. Memory refreshed.", tone: "error" });
      } else {
        setEditorError(e?.data?.message || "Couldn’t save. Try again.");
      }
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const remove = async (entry: LedgerEntry) => {
    if (busyRef.current) return;
    busyRef.current = "delete";
    setBusy("delete");
    setNotice(null);
    try {
      const res = await patchLedger({ revision, op: "delete", id: entry.id });
      setEntries(res.entries);
      setRevision(res.revision);
      setConfirmDelete(null);
      setNotice({ text: "Memory deleted", tone: "success" });
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        setEntries(e.data.entries || []);
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        setConfirmDelete(null);
      } else if (e?.message === "not_found") {
        setConfirmDelete(null);
        await load();
        setNotice({ text: "That memory was already removed. Memory refreshed.", tone: "error" });
      } else {
        setConfirmDelete(null);
        setNotice({ text: e?.data?.message || "Couldn’t delete. Try again.", tone: "error" });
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
    setNotice(null);
    try {
      const res = await patchLedger({ revision, op: "clear" });
      setEntries(res.entries);
      setRevision(res.revision);
      setConfirmClear(false);
      setConflict(false);
      setNotice({ text: "Memory cleared", tone: "success" });
    } catch (e: any) {
      if (e?.message === "conflict" && e?.data) {
        setEntries(e.data.entries || []);
        setRevision(e.data.revision ?? revision);
        setConflict(true);
        setConfirmClear(false);
      } else {
        setConfirmClear(false);
        setNotice({ text: e?.data?.message || "Couldn’t clear. Try again.", tone: "error" });
      }
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === "number" && idx > 0) navigate(-1);
    else navigate("/settings");
  };

  const atCap = entries.length >= cap;

  return (
    <div className="relative min-h-screen pb-[72px]" style={{ backgroundColor: "#F5EFE6" }}>
      <div className="relative z-10 px-5 pt-4 max-w-[430px] mx-auto">
        <div className="flex items-center gap-2">
          <button onClick={goBack} aria-label="Back" className="cursor-pointer flex items-center justify-center" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4" }}>
            <ChevronLeft size={20} color="#1A1208" />
          </button>
          <h1 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 22, fontWeight: 700, color: "#1A1208" }}>Memory</h1>
        </div>
        <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8, lineHeight: 1.5 }}>
          Things Kai remembers across your chats. You can edit or remove any of them.
        </p>

        {notice && (
          <p role={notice.tone === "error" ? "alert" : "status"} style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: notice.tone === "error" ? "#A8401C" : "#58745A", marginTop: 8 }}>
            {notice.text}
          </p>
        )}
        {conflict && !editing && (
          <div role="alert" style={{ backgroundColor: "#FEF3E2", border: "1px solid rgba(212,168,83,0.35)", borderRadius: 14, padding: "12px 14px", marginTop: 8 }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#7A5400" }}>Memory changed in another chat. Review the latest version before saving.</p>
            <button type="button" onClick={() => { setConflict(false); void load(); }} className="cursor-pointer mt-2" style={{ height: 44, padding: "0 14px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600 }}>Reload latest</button>
          </div>
        )}

        {loading ? (
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.5)", marginTop: 16 }}>Loading memory…</p>
        ) : loadError ? (
          <div role="alert" style={{ backgroundColor: "#FDFAF5", borderRadius: 16, padding: 20, marginTop: 16, textAlign: "center" }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208" }}>{loadError}</p>
            <button type="button" onClick={() => void load()} className="cursor-pointer mt-3" style={{ height: 44, padding: "0 18px", borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Retry</button>
          </div>
        ) : entries.length === 0 ? (
          <div style={{ backgroundColor: "#FDFAF5", borderRadius: 20, border: "1px dashed rgba(26,18,8,0.15)", padding: "24px 18px", marginTop: 16, textAlign: "center" }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, color: "#1A1208" }}>No saved memories yet</p>
            <button type="button" onClick={() => openEditor({ text: "" })} className="cursor-pointer mt-3" style={{ height: 48, padding: "0 22px", borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>
              Add memory
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 mt-4">
            {entries.map((e) => (
              <div key={e.id} style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid rgba(26,18,8,0.09)", padding: "12px 14px" }}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 10.5, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(26,18,8,0.45)", marginBottom: 3 }}>
                      {e.label ? `${e.label} · ` : ""}{e.source === "agent" ? "From Kai" : "You"}
                    </p>
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", lineHeight: 1.48, overflowWrap: "anywhere", margin: 0 }}>{e.text}</p>
                  </div>
                  <div className="flex items-center shrink-0" style={{ marginRight: -6 }}>
                    <button type="button" onClick={() => openEditor({ id: e.id, text: e.text, label: e.label })} aria-label={`Edit memory ${e.text.slice(0, 30)}`} title="Edit" className="cursor-pointer flex items-center justify-center" style={{ width: 44, height: 44, border: "none", background: "none", color: "rgba(26,18,8,0.52)" }}>
                      <span className="flex items-center justify-center rounded-lg hover:bg-[#EFE6DA]" style={{ width: 32, height: 32 }}><Pencil size={14} /></span>
                    </button>
                    <button type="button" onClick={() => { if (!busyRef.current) setConfirmDelete(e); }} aria-label={`Delete memory ${e.text.slice(0, 30)}`} title="Delete" className="cursor-pointer flex items-center justify-center" style={{ width: 44, height: 44, border: "none", background: "none", color: "#A8401C" }}>
                      <span className="flex items-center justify-center rounded-lg hover:bg-[#FDF0F0]" style={{ width: 32, height: 32 }}><Trash2 size={14} /></span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={() => openEditor({ text: "" })}
                disabled={atCap || busy !== null}
                className="cursor-pointer flex items-center gap-1.5 flex-1 justify-center"
                style={{ height: 48, borderRadius: 999, border: "none", backgroundColor: atCap ? "#E8E0D4" : "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: atCap || busy !== null ? 0.6 : 1 }}
              >
                <Plus size={16} /> Add memory
              </button>
              <button type="button" onClick={() => { if (!busyRef.current) setConfirmClear(true); }} disabled={busy !== null} className="cursor-pointer" style={{ height: 48, padding: "0 18px", borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "rgba(26,18,8,0.65)", opacity: busy !== null ? 0.6 : 1 }}>
                Clear all
              </button>
            </div>
            {atCap && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.55)" }}>Memory is full. Remove an entry to add another.</p>
            )}
          </div>
        )}

        {editing && (
          <div
            className="items-end sm:items-center"
            style={{ position: "fixed", inset: 0, zIndex: 80, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", justifyContent: "center", padding: "calc(12px + env(safe-area-inset-top)) 20px calc(12px + env(safe-area-inset-bottom))" }}
            onClick={() => {
              if (busyRef.current === "save") return;
              if (isEditorDirty()) return;
              closeEditor();
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="memory-editor-title"
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 400, maxHeight: "calc(100dvh - env(safe-area-inset-top) - env(safe-area-inset-bottom) - 24px)", overflowY: "auto", overscrollBehavior: "contain", backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20 }}
            >
              <div className="flex items-center justify-between">
                <h3 id="memory-editor-title" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>{editing.id ? "Edit memory" : "Add memory"}</h3>
                <button type="button" onClick={closeEditor} disabled={busy === "save"} aria-label="Close editor" className="cursor-pointer" style={{ width: 44, height: 44, borderRadius: 12, border: "none", background: "none" }}><X size={18} /></button>
              </div>
              <label htmlFor="memory-text" className="sr-only">Memory text</label>
              <textarea
                id="memory-text" value={editing.text}
                onChange={(e) => setEditing({ ...editing, text: e.target.value.slice(0, 250) })}
                rows={3}
                style={{ width: "100%", marginTop: 12, borderRadius: 12, border: "1px solid #E8E0D4", padding: 12, fontFamily: "'DM Sans', sans-serif", fontSize: 15, color: "#1A1208", backgroundColor: "#fff", resize: "vertical" }}
              />
              <div className="flex items-center justify-between mt-1">
                <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "rgba(26,18,8,0.45)" }}>{editing.text.length} / 250</span>
              </div>
              <label htmlFor="memory-label" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.55)", marginTop: 8, display: "block" }}>Label (optional)</label>
              <input id="memory-label" value={editing.label ?? ""} onChange={(e) => setEditing({ ...editing, label: e.target.value.slice(0, 60) })} style={{ width: "100%", marginTop: 4, height: 44, borderRadius: 10, border: "1px solid #E8E0D4", padding: "0 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14 }} />

              {conflict && (
                <div role="alert" style={{ backgroundColor: "#FEF3E2", border: "1px solid rgba(212,168,83,0.35)", borderRadius: 12, padding: "10px 12px", marginTop: 12 }}>
                  <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#7A5400" }}>Memory changed in another chat. Reload the latest version or discard your draft.</p>
                  <div className="flex gap-2 mt-2">
                    <button type="button" disabled={busy === "save"} onClick={() => { setConflict(false); setEditing(null); setEditorError(null); void load(); }} className="cursor-pointer flex-1" style={{ minHeight: 44, padding: "0 12px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>Reload latest</button>
                    <button type="button" disabled={busy === "save"} onClick={() => { setConflict(false); setEditing(null); setEditorError(null); }} className="cursor-pointer flex-1" style={{ minHeight: 44, padding: "0 12px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208" }}>Discard draft</button>
                  </div>
                </div>
              )}
              {editorError && (
                <p role="alert" style={{ backgroundColor: "#FDF0F0", border: "1px solid rgba(168,64,28,0.25)", borderRadius: 12, padding: "10px 12px", marginTop: 12, fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#A8401C" }}>{editorError}</p>
              )}

              <button type="button" onClick={() => void save()} disabled={!editing.text.trim() || busy === "save"} className="cursor-pointer w-full mt-4" style={{ height: 48, borderRadius: 999, border: "none", backgroundColor: !editing.text.trim() || busy === "save" ? "#E8E0D4" : "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: !editing.text.trim() || busy === "save" ? 0.75 : 1 }}>
                {busy === "save" ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div
            style={{ position: "fixed", inset: 0, zIndex: 80, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 20px calc(20px + env(safe-area-inset-bottom))" }}
            onClick={() => { if (busy !== "delete") setConfirmDelete(null); }}
          >
            <div role="alertdialog" aria-modal="true" aria-labelledby="memory-delete-title" onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20 }}>
              <h3 id="memory-delete-title" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>Delete this memory?</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8 }}>“{confirmDelete.text}”</p>
              <div className="flex gap-2 mt-4">
                <button type="button" autoFocus disabled={busy === "delete"} onClick={() => setConfirmDelete(null)} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Cancel</button>
                <button type="button" disabled={busy === "delete"} onClick={() => void remove(confirmDelete)} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: busy === "delete" ? 0.75 : 1 }}>{busy === "delete" ? "Deleting…" : "Delete"}</button>
              </div>
            </div>
          </div>
        )}

        {confirmClear && (
          <div
            style={{ position: "fixed", inset: 0, zIndex: 80, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 20px calc(20px + env(safe-area-inset-bottom))" }}
            onClick={() => { if (busy !== "clear") setConfirmClear(false); }}
          >
            <div role="alertdialog" aria-modal="true" aria-labelledby="memory-clear-title" onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20 }}>
              <h3 id="memory-clear-title" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>Clear all memory?</h3>
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8 }}>This removes saved memory. Your chats stay.</p>
              <div className="flex gap-2 mt-4">
                <button type="button" autoFocus disabled={busy === "clear"} onClick={() => setConfirmClear(false)} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>Cancel</button>
                <button type="button" disabled={busy === "clear"} onClick={() => void clearAll()} className="cursor-pointer flex-1" style={{ height: 48, borderRadius: 999, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: busy === "clear" ? 0.75 : 1 }}>{busy === "clear" ? "Clearing…" : "Clear all"}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
