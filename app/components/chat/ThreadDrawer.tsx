import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Brain, Clock, History, Lock, MessageSquarePlus, Mic, MoreHorizontal, Pencil, Search, Settings, Trash2, X } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import type { ChatThreadSummary } from "../../../services/chatApi";

interface ThreadDrawerProps {
  open: boolean;
  onClose: () => void;
  threads: ChatThreadSummary[];
  activeId: string | null;
  hasMore: boolean;
  onLoadMore: () => void;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onOpenThread: (id: string) => void;
  onNewChat: () => void;
  onNewIncognito: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  deletingId: string | null;
}

const FOOTER_LINKS = [
  { label: "Memory", to: "/settings/memory", Icon: Brain },
  { label: "My Voice", to: "/voice", Icon: Mic },
  { label: "History", to: "/history", Icon: History },
  { label: "Settings", to: "/settings", Icon: Settings },
] as const;

const MENU_WIDTH = 164;
const MENU_HEIGHT = 92;

function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function ThreadDrawer(props: ThreadDrawerProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const isIncognito = location.pathname.startsWith("/chat/incognito");
  const [searchQuery, setSearchQuery] = useState("");
  const [menu, setMenu] = useState<{ id: string; top: number; left: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const resetTransient = () => {
    setSearchQuery("");
    setMenu(null);
    setRenaming(null);
    setDeleting(null);
    setRenameError(null);
    setRenameBusy(false);
    setDeleteError(null);
    setDeleteBusy(false);
  };

  // Reset transient drawer state and manage focus on open/close.
  useEffect(() => {
    if (props.open) {
      restoreFocusRef.current = document.activeElement as HTMLElement | null;
      resetTransient();
      const raf = requestAnimationFrame(() => closeBtnRef.current?.focus());
      return () => cancelAnimationFrame(raf);
    }
    resetTransient();
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (target && typeof target.focus === "function") {
      requestAnimationFrame(() => { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } });
    }
  }, [props.open]);

  useEffect(() => {
    setMenu(null);
  }, [props.activeId]);

  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleting) {
        if (!deleteBusy) { setDeleting(null); setDeleteError(null); }
        return;
      }
      if (renaming) {
        if (!renameBusy) { setRenaming(null); setRenameError(null); }
        return;
      }
      if (menu) {
        setMenu(null);
        menuTriggerRef.current?.focus({ preventScroll: true });
        return;
      }
      props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.open, deleting, renaming, deleteBusy, renameBusy, menu, props.onClose]);

  // Dismiss the per-thread menu on outside pointerdown, scroll, or resize.
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || menuTriggerRef.current?.contains(target))) return;
      setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);

  const toggleMenu = (id: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menu?.id === id) {
      setMenu(null);
      return;
    }
    const trigger = event.currentTarget;
    menuTriggerRef.current = trigger;
    const rect = trigger.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    const top = rect.bottom + MENU_HEIGHT + 8 <= window.innerHeight
      ? rect.bottom + 4
      : Math.max(8, Math.min(rect.top - MENU_HEIGHT - 4, window.innerHeight - MENU_HEIGHT - 8));
    setMenu({ id, top, left });
  };

  const saveRename = async () => {
    if (!renaming || renameBusy) return;
    const t = renaming.title.trim();
    if (t.length < 1 || t.length > 56) { setRenameError("Use 1–56 characters."); return; }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await props.onRename(renaming.id, t);
      setRenaming(null);
      setRenameError(null);
    } catch {
      setRenameError("Couldn’t save. Try again.");
    } finally {
      setRenameBusy(false);
    }
  };

  const runDelete = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await props.onDelete(deleting.id);
      setDeleting(null);
    } catch {
      setDeleteError("Couldn’t finish deleting. Try again.");
    } finally {
      setDeleteBusy(false);
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const filtered = q ? props.threads.filter((t) => t.title.toLowerCase().includes(q)) : props.threads;
  const menuThread = menu ? props.threads.find((t) => t.id === menu.id) : null;

  return (
    <AnimatePresence>
      {props.open && (
        <div style={{ position: "fixed", inset: 0, zIndex: 70 }} role="dialog" aria-modal="true" aria-label="Chats">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            style={{ position: "absolute", inset: 0, backgroundColor: "rgba(26,18,8,0.35)" }}
            onClick={props.onClose}
          />
          <motion.aside
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", stiffness: 410, damping: 38 }}
            style={{
              position: "absolute", top: 0, bottom: 0, left: 0,
              width: "min(320px, calc(100vw - 48px))",
              backgroundColor: "#FDFAF5", borderRight: "1px solid #E8E0D4",
              display: "flex", flexDirection: "column",
            }}
          >
            <div className="flex items-center justify-between gap-2" style={{ padding: "calc(8px + env(safe-area-inset-top, 0px)) 10px 6px 14px" }}>
              <h2 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 24, fontWeight: 700, fontStyle: "italic", color: "#1A1208", lineHeight: 1.05, letterSpacing: "-0.02em" }}>
                Chats
              </h2>
              <button ref={closeBtnRef} type="button" onClick={props.onClose} aria-label="Close chats" className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#F5E8E0]/70 active:scale-[0.94]" style={{ width: 34, height: 34, border: "none", background: "none", color: "rgba(26,18,8,0.6)" }}>
                <X size={17} />
              </button>
            </div>
            <div style={{ padding: "0 10px 8px" }} className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={props.onNewChat} className="cursor-pointer flex items-center justify-center gap-1.5 rounded-[9px] transition-all hover:bg-[#2A2015] active:scale-[0.98]" style={{ height: 34, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, padding: "0 10px" }}>
                <MessageSquarePlus size={14} /> New chat
              </button>
              <button type="button" onClick={props.onNewIncognito} className="cursor-pointer flex items-center justify-center gap-1.5 rounded-[9px] transition-all hover:bg-[#F5E8E0]/60 active:scale-[0.98]" style={{ height: 34, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.1)", background: "transparent", color: "#1A1208", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, padding: "0 10px" }}>
                <Lock size={13} color="#C8522A" /> {isIncognito ? "New private" : "Incognito"}
              </button>
            </div>

            {isIncognito ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center px-6 pb-8">
                <div className="flex items-center justify-center mb-3" style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "#F5E8E0", color: "#A8401C" }}>
                  <Lock size={18} />
                </div>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600, color: "#1A1208", lineHeight: 1.4, margin: 0 }}>
                  Saved chats are hidden in incognito.
                </p>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#6B5E52", lineHeight: 1.45, marginTop: 4 }}>
                  This chat won’t be saved.
                </p>
              </div>
            ) : (
              <>
                <div style={{ padding: "0 10px 6px" }}>
                  <div className="relative flex items-center gap-2 h-9 rounded-[9px] bg-[#F5EFE6] px-2.5 transition-all focus-within:bg-[#FFFFFF]" style={{ boxShadow: "0 0 0 1px rgba(26,18,8,0.08)" }}>
                    <Search size={14} strokeWidth={1.8} color="rgba(26,18,8,0.42)" className="shrink-0" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search chats…"
                      aria-label="Search loaded chats"
                      className="flex-1 min-w-0 h-full bg-transparent outline-none text-[13px] text-[#1A1208] placeholder:text-[#7D6F61] [&::-webkit-search-cancel-button]:hidden"
                      style={{ fontFamily: "'DM Sans', sans-serif", border: "none" }}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        aria-label="Clear search"
                        className="cursor-pointer shrink-0 flex items-center justify-center rounded-md transition-colors hover:bg-black/5"
                        style={{ width: 24, height: 24, marginRight: -4, border: "none", background: "none", color: "#6B5E52", padding: 0 }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
                <nav aria-label="Saved chats" className="flex-1 overflow-y-auto" style={{ padding: "4px 8px 8px" }}>
                  {q && props.hasMore && (
                    <button
                      type="button"
                      onClick={props.onLoadMore}
                      disabled={props.loading}
                      className="cursor-pointer w-full mb-2 flex items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-[#DCCFC0] bg-[#FBF7F0] transition-colors hover:bg-[#F5E8E0]"
                      style={{ minHeight: 36, padding: "6px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#9E3B1A", opacity: props.loading ? 0.6 : 1 }}
                    >
                      {props.loading ? "Loading older chats…" : "Load older chats to search more"}
                    </button>
                  )}
                  {props.loading && props.threads.length === 0 ? (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#6B5E52", padding: "8px 8px" }}>Loading chats…</p>
                  ) : props.error && props.threads.length === 0 ? (
                    <div role="alert" className="flex items-center justify-between gap-2" style={{ padding: "8px 8px" }}>
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#A8401C" }}>{props.error}</span>
                      {props.onRetry && (
                        <button type="button" onClick={props.onRetry} disabled={props.loading} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 12px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", opacity: props.loading ? 0.5 : 1 }}>
                          Retry
                        </button>
                      )}
                    </div>
                  ) : filtered.length === 0 ? (
                    <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#6B5E52", padding: "8px 8px" }}>
                      {q ? (props.hasMore ? "No matches in loaded chats yet." : "No matching chats") : "No saved chats yet"}
                    </p>
                  ) : filtered.map((t) => (
                    <div key={t.id}>
                      <div className="transition-colors hover:bg-[#F5E8E0]/60" style={{ display: "flex", alignItems: "center", gap: 2, borderRadius: 9, backgroundColor: props.activeId === t.id ? "#F5E8E0" : "transparent", opacity: props.deletingId === t.id ? 0.6 : 1 }}>
                        <button
                          type="button"
                          onClick={() => { setMenu(null); props.onOpenThread(t.id); }}
                          aria-label={`Open chat ${t.title}`}
                          className="cursor-pointer flex-1 text-left"
                          style={{ background: "none", border: "none", padding: "7px 4px 7px 10px", minWidth: 0 }}
                        >
                          <span className="block truncate" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: props.activeId === t.id ? 600 : 500, color: "#1A1208", lineHeight: 1.28, letterSpacing: "-0.01em" }}>{t.title}</span>
                          <span className="flex items-center gap-1" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10.5, color: "rgba(26,18,8,0.48)", marginTop: 1.5, lineHeight: 1.2 }}>
                            <Clock size={10} /> {timeAgo(t.updated_at)}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => toggleMenu(t.id, e)}
                          aria-label={`Chat options for ${t.title}`}
                          aria-haspopup="menu"
                          aria-expanded={menu?.id === t.id}
                          aria-controls={menu?.id === t.id ? menuId : undefined}
                          className="cursor-pointer flex items-center justify-center shrink-0 rounded-md transition-colors hover:bg-black/5"
                          style={{ width: 32, height: 32, marginRight: 2, border: "none", background: menu?.id === t.id ? "rgba(26,18,8,0.06)" : "none", color: "#6B5E52" }}
                        >
                          <MoreHorizontal size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {props.error && props.threads.length > 0 && (
                    <div role="alert" className="flex items-center justify-between gap-2" style={{ padding: "8px 8px" }}>
                      <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#A8401C" }}>{props.error}</span>
                      {props.onRetry && (
                        <button type="button" onClick={props.onRetry} disabled={props.loading} className="cursor-pointer shrink-0" style={{ height: 32, padding: "0 12px", borderRadius: 10, border: "1px solid #E8E0D4", background: "#FDFAF5", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "#1A1208", opacity: props.loading ? 0.5 : 1 }}>
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                  {props.hasMore && !q && (
                    <button type="button" onClick={props.onLoadMore} disabled={props.loading} className="cursor-pointer w-full" style={{ height: 44, borderRadius: 12, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "rgba(26,18,8,0.65)", marginTop: 8, opacity: props.loading ? 0.55 : 1 }}>
                      {props.loading ? "Loading…" : "Load older chats"}
                    </button>
                  )}
                </nav>
              </>
            )}

            <div style={{ borderTop: "1px solid rgba(26,18,8,0.08)", padding: "8px 8px calc(8px + env(safe-area-inset-bottom, 0px)) calc(8px + env(safe-area-inset-left, 0px))" }}>
              <div className="grid grid-cols-2 gap-1">
                {FOOTER_LINKS.map(({ label, to, Icon }) => (
                  <button key={to} type="button" onClick={() => navigate(to)} className="cursor-pointer flex items-center gap-2 text-left rounded-lg transition-colors hover:bg-[#F5E8E0]/60 active:scale-[0.98]" style={{ height: 34, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.78)", padding: "0 9px", minWidth: 0 }}>
                    <Icon size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
              </div>
            </div>
          </motion.aside>

          {menu && menuThread && createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label="Chat actions"
              style={{
                position: "fixed",
                left: menu.left,
                top: menu.top,
                zIndex: 78,
                width: MENU_WIDTH,
                padding: 5,
                backgroundColor: "#FDFAF5",
                border: "1px solid #E8E0D4",
                borderRadius: 14,
                boxShadow: "0 10px 28px rgba(26,18,8,0.16)",
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="cursor-pointer w-full flex items-center gap-2.5 text-left rounded-[9px] transition-colors hover:bg-[#F5E8E0]"
                style={{ height: 40, padding: "0 10px", border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 500, color: "#1A1208" }}
                onClick={() => { setMenu(null); setRenameError(null); setRenaming({ id: menuThread.id, title: menuThread.title }); }}
              >
                <Pencil size={15} color="rgba(26,18,8,0.6)" /> Rename
              </button>
              <button
                type="button"
                role="menuitem"
                className="cursor-pointer w-full flex items-center gap-2.5 text-left rounded-[9px] transition-colors hover:bg-[#FDF0F0]"
                style={{ height: 40, padding: "0 10px", border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 500, color: "#A8401C" }}
                onClick={() => { setMenu(null); setDeleteError(null); setDeleting({ id: menuThread.id, title: menuThread.title }); }}
              >
                <Trash2 size={15} color="#A8401C" /> Delete
              </button>
            </div>,
            document.body
          )}

          {renaming && (
            <div style={{ position: "fixed", inset: 0, zIndex: 80, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 20px calc(20px + env(safe-area-inset-bottom, 0px))" }} onClick={() => { if (!renameBusy) { setRenaming(null); setRenameError(null); } }}>
              <div role="dialog" aria-modal="true" aria-label="Rename chat" onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, maxHeight: "calc(100dvh - 40px)", overflowY: "auto", backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20, boxShadow: "0 18px 48px rgba(26,18,8,0.22)" }}>
                <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 17, fontWeight: 700, color: "#1A1208", margin: 0 }}>Rename chat</h3>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "#6B5E52", marginTop: 4 }}>Give this conversation a short, recognizable title.</p>
                <label htmlFor="rename-input" className="sr-only">Chat title</label>
                <input
                  id="rename-input" autoFocus value={renaming.title} disabled={renameBusy} maxLength={56}
                  onChange={(e) => { setRenaming({ ...renaming, title: e.target.value }); setRenameError(null); }}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { if (!renameBusy) { setRenaming(null); setRenameError(null); } }
                    if (e.key === "Enter") { e.preventDefault(); void saveRename(); }
                  }}
                  className="w-full mt-3 h-12 rounded-xl border border-[#E8E0D4] bg-white px-3.5 text-[15px] text-[#1A1208] outline-none transition-all focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/15"
                  style={{ fontFamily: "'DM Sans', sans-serif" }}
                />
                {renameError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "#A8401C", marginTop: 6 }}>{renameError}</p>}
                <div className="flex gap-2 mt-4">
                  <button type="button" onClick={() => { if (!renameBusy) { setRenaming(null); setRenameError(null); } }} disabled={renameBusy} className="cursor-pointer flex-1 rounded-full transition-colors hover:bg-[#F5EFE6]" style={{ height: 48, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "rgba(26,18,8,0.72)", opacity: renameBusy ? 0.5 : 1 }}>Cancel</button>
                  <button
                    type="button"
                    onClick={() => void saveRename()}
                    disabled={renameBusy}
                    className="cursor-pointer flex-1 rounded-full transition-all hover:opacity-95 active:scale-[0.99]"
                    style={{ height: 48, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: renameBusy ? 0.6 : 1 }}
                  >
                    {renameBusy ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {deleting && (
            <div style={{ position: "fixed", inset: 0, zIndex: 80, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px 20px calc(20px + env(safe-area-inset-bottom, 0px))" }} onClick={() => { if (!deleteBusy) { setDeleting(null); setDeleteError(null); } }}>
              <div role="dialog" aria-modal="true" aria-label="Delete chat" onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 380, maxHeight: "calc(100dvh - 40px)", overflowY: "auto", backgroundColor: "#FDFAF5", borderRadius: 20, padding: 20, boxShadow: "0 18px 48px rgba(26,18,8,0.22)" }}>
                <div className="flex items-center justify-center mb-3" style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: "#FDF0F0", color: "#A8401C" }}>
                  <Trash2 size={18} />
                </div>
                <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 17, fontWeight: 700, color: "#1A1208", lineHeight: 1.3, overflowWrap: "anywhere", margin: 0 }}>Delete “{deleting.title}”?</h3>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.62)", lineHeight: 1.5, marginTop: 8 }}>
                  This removes the conversation and its screenshots. Saved memory stays.
                </p>
                {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, lineHeight: 1.4, color: "#A8401C", marginTop: 8 }}>{deleteError}</p>}
                <div className="flex flex-col gap-2 mt-5">
                  <button type="button" autoFocus onClick={() => { setDeleting(null); setDeleteError(null); }} disabled={deleteBusy} className="cursor-pointer rounded-full transition-colors hover:bg-[#F5EFE6]" style={{ height: 48, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "rgba(26,18,8,0.72)", opacity: deleteBusy ? 0.5 : 1 }}>Cancel</button>
                  <button
                    type="button"
                    onClick={() => void runDelete()}
                    disabled={deleteBusy}
                    className="cursor-pointer rounded-full transition-all hover:opacity-95 active:scale-[0.99]"
                    style={{ height: 48, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, opacity: deleteBusy ? 0.6 : 1 }}
                  >
                    {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete chat"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatePresence>
  );
}
