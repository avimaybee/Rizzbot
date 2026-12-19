import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  Brain,
  Clock,
  History as HistoryIcon,
  Lock,
  Mic,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Plus,
  Search,
  Settings as SettingsIcon,
  Trash2,
  X,
} from "lucide-react";
import type { ChatThreadSummary } from "../../../services/chatApi";
import { R2Image } from "../ui/R2Image";
import { formatTimeAgo } from "../../utils/formatTime";
import { TypingDots } from "./AssistantBubbles";

export function useIsDesktop(): boolean {
  const [v, setV] = useState(() => typeof window !== "undefined" && window.innerWidth >= 900);
  useEffect(() => {
    const onResize = () => setV(window.innerWidth >= 900);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return v;
}

export function ChatImage({
  srcOrKey,
  index,
  total,
  onOpen,
  onImageLoad,
}: {
  srcOrKey: string;
  index: number;
  total: number;
  onOpen: () => void;
  onImageLoad?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const placeholder = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    const node = placeholder.current;
    if (!node || nearby) return;
    if (typeof IntersectionObserver === "undefined") { setNearby(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNearby(true);
        observer.disconnect();
      }
    }, { rootMargin: "600px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nearby, srcOrKey]);
  if (failed || !srcOrKey) {
    return (
      <div style={{ width: 120, height: 90, borderRadius: 10, border: "1px solid #E8E0D4", backgroundColor: "#FDFAF5", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)" }}>
        Image {index + 1} unavailable
      </div>
    );
  }
  if (srcOrKey.startsWith("data:") || srcOrKey.startsWith("blob:") || srcOrKey.startsWith("http")) {
    return (
      <button type="button" onClick={onOpen} aria-label={`Open image ${index + 1} of ${total}`} className="cursor-pointer" style={{ background: "none", border: "none", padding: 0 }}>
        <img src={srcOrKey} alt={`Screenshot ${index + 1}`} onLoad={onImageLoad} onError={() => setFailed(true)} style={{ width: 120, height: 90, borderRadius: 10, objectFit: "cover", border: "1px solid #E8E0D4" }} />
      </button>
    );
  }
  return (
    <div ref={placeholder} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }} role="button" tabIndex={0} aria-label={`Open image ${index + 1} of ${total}`} style={{ cursor: "pointer", width: 120, height: 90, backgroundColor: "#EFE6DA", borderRadius: 10 }}>
      {nearby && <R2Image srcOrKey={srcOrKey} alt={`Screenshot ${index + 1}`} onLoad={onImageLoad} style={{ width: 120, height: 90, borderRadius: 10, objectFit: "cover", border: "1px solid #E8E0D4" }} />}
    </div>
  );
}

export function NavLink({ label, to, active }: { label: string; to: string; active?: boolean }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(to)}
      aria-current={active ? "page" : undefined}
      className={`cursor-pointer flex-1 text-center transition-all duration-150 active:scale-[0.97] ${
        active ? "hover:bg-[#2A2015]" : "hover:bg-[#FDFAF5]/70"
      }`}
      style={{
        height: 34,
        borderRadius: 9,
        backgroundColor: active ? "#1A1208" : "transparent",
        color: active ? "#FFFFFF" : "rgba(26,18,8,0.6)",
        boxShadow: active ? "0 1px 2px rgba(26,18,8,0.18)" : "none",
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: "-0.01em",
        border: "none",
      }}
    >
      {label}
    </button>
  );
}

export function FooterLink({ to, label, icon }: { to: string; label: string; icon: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(to)}
      className="cursor-pointer flex items-center gap-2 text-left rounded-lg transition-all hover:bg-[#F5E8E0]/60 active:scale-[0.98]"
      style={{
        height: 34,
        border: "none",
        background: "none",
        padding: "0 9px",
        minWidth: 0,
        fontFamily: "'DM Sans', sans-serif",
        fontSize: 13,
        fontWeight: 500,
        color: "rgba(26,18,8,0.78)",
      }}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

export function DesktopThreadList(props: {
  threads: ChatThreadSummary[];
  activeId: string | null;
  hasMore: boolean;
  onLoadMore: () => void;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onNewIncognito: () => void;
  onRename: (id: string, t: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  deletingId: string | null;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [confirming, setConfirming] = useState<{ id: string; title: string } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!menuFor) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuFor(null); };
    const onClick = () => setMenuFor(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); };
  }, [menuFor]);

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

  const q = searchQuery.trim().toLowerCase();
  const filteredThreads = q ? props.threads.filter((t) => t.title.toLowerCase().includes(q)) : props.threads;

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
      <div style={{ padding: "12px 10px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          className="flex items-center"
          style={{
            gap: 2,
            padding: 2,
            borderRadius: 12,
            backgroundColor: "rgba(26,18,8,0.05)",
            boxShadow: "inset 0 0 0 1px rgba(26,18,8,0.035)",
          }}
        >
          <NavLink label="Chat" active to="/chat" />
          <NavLink label="Quick" to="/quick" />
        </div>
        <button
          type="button"
          onClick={props.onNew}
          className="cursor-pointer flex items-center justify-center gap-1.5 transition-all duration-150 hover:bg-[#2A2015] active:scale-[0.985]"
          style={{
            height: 38,
            borderRadius: 11,
            border: "none",
            backgroundColor: "#1A1208",
            color: "#FFFFFF",
            boxShadow: "0 1px 2px rgba(26,18,8,0.18), inset 0 1px 0 rgba(255,255,255,0.07)",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13.5,
            fontWeight: 600,
            letterSpacing: "-0.01em",
          }}
        >
          <Plus size={15} strokeWidth={2.3} /> New chat
        </button>
        <div
          className="relative flex items-center gap-2 transition-colors focus-within:bg-white"
          style={{
            height: 36,
            padding: "0 10px",
            borderRadius: 9,
            backgroundColor: "#F5EFE6",
            boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
          }}
        >
          <Search size={14} strokeWidth={1.8} color="rgba(26,18,8,0.42)" className="shrink-0" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter chats…"
            aria-label="Filter chats"
            className="flex-1 min-w-0 h-full bg-transparent outline-none text-[13px] text-[#1A1208] placeholder:text-[#7D6F61] [&::-webkit-search-cancel-button]:hidden"
            style={{ fontFamily: "'DM Sans', sans-serif", border: "none" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear filter"
              className="cursor-pointer shrink-0 flex items-center justify-center rounded-md transition-all hover:bg-black/5 active:scale-90"
              style={{ width: 24, height: 24, marginRight: -4, border: "none", background: "none", color: "#6B5E52", padding: 0 }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      <nav aria-label="Saved chats" className="flex-1 overflow-y-auto" style={{ padding: "2px 8px 8px" }}>
        {props.loading && props.threads.length === 0 ? (
          <div role="status" aria-label="Loading chats" className="flex flex-col gap-1.5" style={{ padding: "2px 0" }}>
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                style={{
                  padding: "8px 8px",
                  borderRadius: 10,
                  backgroundColor: i === 0 ? "#F5E8E0" : "transparent",
                }}
              >
                <div
                  className="animate-pulse"
                  style={{ height: 12, width: `${68 - i * 9}%`, borderRadius: 6, backgroundColor: "rgba(26,18,8,0.11)" }}
                />
                <div
                  className="animate-pulse"
                  style={{ height: 8, width: 46, borderRadius: 5, backgroundColor: "rgba(26,18,8,0.06)", marginTop: 6 }}
                />
              </div>
            ))}
          </div>
        ) : props.error && props.threads.length === 0 ? (
          <div
            role="alert"
            style={{
              margin: "4px 2px",
              padding: 10,
              borderRadius: 11,
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.4, color: "#A8401C", margin: 0 }}>
              {props.error}
            </p>
            {props.onRetry && (
              <button
                type="button"
                onClick={props.onRetry}
                disabled={props.loading}
                className="cursor-pointer mt-2 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{
                  height: 30,
                  padding: "0 12px",
                  borderRadius: 8,
                  border: "none",
                  backgroundColor: "#FDFAF5",
                  boxShadow: "0 0 0 1px rgba(26,18,8,0.09)",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12,
                  fontWeight: 600,
                  color: "#1A1208",
                  opacity: props.loading ? 0.5 : 1,
                }}
              >
                Retry
              </button>
            )}
          </div>
        ) : filteredThreads.length === 0 ? (
          <div className="flex flex-col items-center text-center" style={{ padding: "20px 12px", gap: 6 }}>
            <span
              className="flex items-center justify-center"
              style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: "#F5EFE6", color: "#C8522A" }}
            >
              <Search size={15} strokeWidth={1.9} />
            </span>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, lineHeight: 1.45, color: "rgba(26,18,8,0.55)", margin: 0 }}>
              {q ? (props.hasMore ? "No matches in loaded chats yet." : "No matching chats") : "No saved chats yet"}
            </p>
          </div>
        ) : (
          filteredThreads.map((t) => {
            const active = props.activeId === t.id;
            const menuOpen = menuFor === t.id;
            const stamp = formatTimeAgo(t.updated_at);
            return (
              <div key={t.id} style={{ position: "relative" }}>
                <div
                  className="group flex items-center transition-all duration-150 hover:bg-[#F5E8E0]/65"
                  style={{
                    gap: 2,
                    borderRadius: 10,
                    backgroundColor: active ? "#F5E8E0" : "transparent",
                    boxShadow: active ? "inset 0 0 0 1px rgba(168,64,28,0.09)" : "inset 0 0 0 1px transparent",
                    opacity: props.deletingId === t.id ? 0.55 : 1,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => { setMenuFor(null); props.onOpen(t.id); }}
                    aria-label={`Open chat ${t.title}`}
                    aria-current={active ? "page" : undefined}
                    className="cursor-pointer flex-1 text-left min-w-0 origin-left transition-transform active:scale-[0.99]"
                    style={{ background: "none", border: "none", padding: "7px 4px 7px 10px", borderRadius: 10 }}
                  >
                    <span
                      className="block truncate"
                      style={{
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 13.5,
                        fontWeight: active ? 600 : 500,
                        color: "#1A1208",
                        lineHeight: 1.28,
                        letterSpacing: "-0.01em",
                      }}
                    >
                      {t.title}
                    </span>
                    {stamp && (
                      <span
                        className="flex items-center gap-1"
                        style={{
                          fontFamily: "'JetBrains Mono', monospace",
                          fontSize: 10.5,
                          color: active ? "rgba(158,59,26,0.7)" : "rgba(26,18,8,0.45)",
                          marginTop: 1.5,
                          lineHeight: 1.2,
                        }}
                      >
                        <Clock size={10} strokeWidth={2} /> {stamp.replace(/^Just now$/, "just now")}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setDeleteError(null); setMenuFor(menuOpen ? null : t.id); }}
                    aria-label={`Chat options for ${t.title}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    className={`cursor-pointer flex items-center justify-center shrink-0 rounded-lg transition-all hover:bg-black/5 active:scale-90 ${
                      menuOpen
                        ? "opacity-100"
                        : active
                          ? "opacity-60 group-hover:opacity-100 group-focus-within:opacity-100"
                          : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                    }`}
                    style={{
                      width: 30,
                      height: 30,
                      marginRight: 4,
                      border: "none",
                      background: menuOpen ? "rgba(26,18,8,0.07)" : "none",
                      color: "#6B5E52",
                    }}
                  >
                    <MoreHorizontal size={16} />
                  </button>
                </div>
                {menuOpen && (
                  <div
                    role="menu"
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: "absolute",
                      right: 4,
                      top: 38,
                      zIndex: 40,
                      minWidth: 148,
                      padding: 4,
                      backgroundColor: "#FDFAF5",
                      boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 8px 24px rgba(26,18,8,0.14)",
                      borderRadius: 12,
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="cursor-pointer w-full flex items-center gap-2 text-left rounded-lg transition-colors hover:bg-[#F5E8E0]"
                      style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}
                      onClick={() => { setRenaming({ id: t.id, title: t.title }); setMenuFor(null); }}
                    >
                      <Pencil size={14} /> Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="cursor-pointer w-full flex items-center gap-2 text-left rounded-lg transition-colors hover:bg-[#FDF0F0]"
                      style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#A8401C" }}
                      onClick={() => { setConfirming({ id: t.id, title: t.title }); setMenuFor(null); }}
                    >
                      <Trash2 size={14} /> Delete
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        {renaming && (
          <div
            role="dialog"
            aria-label="Rename chat"
            style={{
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 2px 8px rgba(26,18,8,0.04)",
              borderRadius: 12,
              margin: "4px 2px",
              padding: 10,
            }}
          >
            <label htmlFor="desktop-rename" className="sr-only">Chat title</label>
            <input
              id="desktop-rename"
              autoFocus
              value={renaming.title}
              maxLength={56}
              disabled={renameBusy}
              onChange={(e) => { setRenaming({ ...renaming, title: e.target.value }); if (renameError) setRenameError(null); }}
              onKeyDown={(e) => {
                if (e.key === "Escape") { if (!renameBusy) { setRenaming(null); setRenameError(null); } }
                if (e.key === "Enter") { e.preventDefault(); void saveRename(); }
              }}
              className="w-full outline-none transition-all focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/15"
              style={{ height: 36, borderRadius: 9, border: "1px solid #E8E0D4", padding: "0 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, backgroundColor: "#fff", color: "#1A1208" }}
            />
            {renameError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 5 }}>{renameError}</p>}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={() => { if (!renameBusy) { setRenaming(null); setRenameError(null); } }}
                disabled={renameBusy}
                className="cursor-pointer flex-1 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.72)", opacity: renameBusy ? 0.5 : 1 }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void saveRename()}
                disabled={renameBusy}
                className="cursor-pointer flex-1 transition-all hover:opacity-95 active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, opacity: renameBusy ? 0.6 : 1 }}
              >
                {renameBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        )}
        {confirming && (
          <div
            role="alertdialog"
            aria-label="Delete chat"
            style={{
              backgroundColor: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 2px 8px rgba(26,18,8,0.04)",
              borderRadius: 12,
              margin: "4px 2px",
              padding: 10,
            }}
          >
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#1A1208", fontWeight: 600, margin: 0 }}>Delete “{confirming.title}”?</p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.6)", marginTop: 4, lineHeight: 1.45 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
            {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 5 }}>{deleteError}</p>}
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                autoFocus
                onClick={() => { setConfirming(null); setDeleteError(null); }}
                disabled={deleteBusy}
                className="cursor-pointer flex-1 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.72)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => {
                  const id = confirming.id;
                  setDeleteBusy(true);
                  setDeleteError(null);
                  void props.onDelete(id).then(() => setConfirming(null)).catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
                }}
                className="cursor-pointer flex-1 transition-all hover:opacity-95 active:scale-[0.98]"
                style={{ height: 34, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, opacity: deleteBusy ? 0.6 : 1 }}
              >
                {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        )}
        {props.error && props.threads.length > 0 && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2"
            style={{ margin: "4px 2px", padding: "8px 10px", borderRadius: 10, backgroundColor: "#FBF7F0", boxShadow: "0 0 0 1px rgba(26,18,8,0.07)" }}
          >
            <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C" }}>{props.error}</span>
            {props.onRetry && (
              <button
                type="button"
                onClick={props.onRetry}
                disabled={props.loading}
                className="cursor-pointer shrink-0 transition-all hover:bg-[#F5E8E0] active:scale-[0.98]"
                style={{ height: 28, padding: "0 10px", borderRadius: 8, border: "none", backgroundColor: "#FDFAF5", boxShadow: "0 0 0 1px rgba(26,18,8,0.09)", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, color: "#1A1208", opacity: props.loading ? 0.5 : 1 }}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {props.hasMore && (
          <button
            type="button"
            onClick={props.onLoadMore}
            disabled={props.loading}
            className="cursor-pointer w-full mt-1.5 transition-all hover:bg-[#F5E8E0] active:scale-[0.99]"
            style={{
              height: 36,
              borderRadius: 10,
              border: "none",
              background: "#FBF7F0",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.08)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              fontWeight: 600,
              color: "rgba(26,18,8,0.68)",
              opacity: props.loading ? 0.55 : 1,
            }}
          >
            {props.loading ? "Loading…" : "Load older chats"}
          </button>
        )}
      </nav>
      <div style={{ borderTop: "1px solid rgba(26,18,8,0.08)", padding: "8px 8px 10px", display: "flex", flexDirection: "column", gap: 2 }}>
        <button
          type="button"
          onClick={() => props.onNewIncognito()}
          className="cursor-pointer w-full flex items-center gap-2 rounded-lg px-2.5 text-left transition-all hover:bg-[#F5E8E0]/60 active:scale-[0.98]"
          style={{ height: 34, border: "none", background: "none", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "rgba(26,18,8,0.78)" }}
        >
          <Lock size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />
          <span className="truncate">Incognito chat</span>
        </button>
        <div className="grid grid-cols-2 gap-1">
          <FooterLink to="/settings/memory" label="Memory" icon={<Brain size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/voice" label="My Voice" icon={<Mic size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/history" label="History" icon={<HistoryIcon size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
          <FooterLink to="/settings" label="Settings" icon={<SettingsIcon size={14.5} strokeWidth={1.9} color="#C8522A" className="shrink-0" />} />
        </div>
      </div>
    </div>
  );
}

export function ThreadOverflowMenu({
  onRename,
  onOpenNote,
  onDelete,
  currentTitle,
}: {
  onRename: (t: string) => Promise<void>;
  onOpenNote: () => void;
  onDelete: () => Promise<void>;
  currentTitle: string;
}) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(currentTitle);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!open && !renaming && !confirming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || renameBusy || deleteBusy) return;
      setOpen(false);
      setRenaming(false);
      setRenameError(null);
      setConfirming(false);
    };
    const onClick = () => { if (open) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("click", onClick); };
  }, [open, renaming, confirming, renameBusy, deleteBusy]);

  const submitRename = async () => {
    if (renameBusy) return;
    const t = value.trim();
    if (t.length < 1 || t.length > 56) { setRenameError("Use 1–56 characters."); return; }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(t);
      setRenaming(false);
      setRenameError(null);
    } catch {
      setRenameError("Couldn’t save. Try again.");
    } finally {
      setRenameBusy(false);
    }
  };

  return (
    <div style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => {
          if (renameBusy || deleteBusy) return;
          if (renaming || confirming) { setRenaming(false); setConfirming(false); setOpen(false); setRenameError(null); } else setOpen((v) => !v);
        }}
        aria-label={open ? "Close chat options" : "Chat options"}
        aria-haspopup="menu"
        aria-expanded={open}
        className="cursor-pointer flex items-center justify-center rounded-lg transition-all hover:bg-[#EFE6DA] active:scale-[0.94]"
        style={{ width: 34, height: 34, border: "none", background: "none", color: "#1A1208" }}
      >
        <MoreHorizontal size={18} />
      </button>
      {open && !renaming && !confirming && (
        <div role="menu" style={{ position: "absolute", top: 38, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", boxShadow: "0 0 0 1px rgba(26,18,8,0.09), 0 8px 24px rgba(26,18,8,0.14)", borderRadius: 11, minWidth: 156, padding: 4 }}>
          <button type="button" role="menuitem" onClick={() => { setValue(currentTitle); setRenameError(null); setRenaming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/60 rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}>
            <Pencil size={14} /> Rename
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpenNote(); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#F5E8E0]/60 rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#1A1208" }}>
            <NotebookPen size={14} /> Thread context
          </button>
          <button type="button" role="menuitem" onClick={() => { setDeleteError(null); setConfirming(true); setOpen(false); }} className="cursor-pointer w-full flex items-center gap-2 text-left hover:bg-[#FDF0F0] rounded-lg" style={{ background: "none", border: "none", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 500, color: "#A8401C" }}>
            <Trash2 size={14} /> Delete
          </button>
        </div>
      )}
      {renaming && (
        <div role="dialog" aria-label="Rename chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 12, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 260 }}>
          <label htmlFor="chat-rename" className="sr-only">Chat title</label>
          <input
            id="chat-rename"
            autoFocus
            value={value}
            disabled={renameBusy}
            onChange={(e) => { setValue(e.target.value); if (renameError) setRenameError(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void submitRename(); }
            }}
            style={{ width: "100%", height: 42, borderRadius: 10, border: "1px solid #E8E0D4", padding: "0 12px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, backgroundColor: "#fff" }}
          />
          {renameError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{renameError}</p>}
          <div className="flex gap-2 mt-2">
            <button type="button" disabled={renameBusy} onClick={() => { if (!renameBusy) { setRenaming(false); setRenameError(null); } }} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13, opacity: renameBusy ? 0.5 : 1 }}>Cancel</button>
            <button type="button" disabled={renameBusy} onClick={() => void submitRename()} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13, opacity: renameBusy ? 0.6 : 1 }}>{renameBusy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" aria-label="Delete chat" style={{ position: "absolute", top: 46, right: 0, zIndex: 60, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", borderRadius: 14, padding: 14, boxShadow: "0 8px 24px rgba(26,18,8,0.12)", width: 280 }}>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", fontWeight: 600 }}>Delete “{currentTitle}”?</p>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13, color: "rgba(26,18,8,0.6)", marginTop: 6 }}>This removes the conversation and its screenshots. Saved memory stays.</p>
          {deleteError && <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 6 }}>{deleteError}</p>}
          <div className="flex gap-2 mt-3">
            <button type="button" autoFocus onClick={() => { setConfirming(false); setDeleteError(null); }} disabled={deleteBusy} className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "1px solid #E8E0D4", background: "transparent", fontWeight: 600, fontSize: 13, opacity: deleteBusy ? 0.5 : 1 }}>Cancel</button>
            <button
              type="button"
              disabled={deleteBusy}
              onClick={() => {
                setDeleteBusy(true);
                setDeleteError(null);
                void onDelete().then(() => { setConfirming(false); setDeleteError(null); }).catch(() => setDeleteError("Couldn’t finish deleting. Try again.")).finally(() => setDeleteBusy(false));
              }}
              className="cursor-pointer flex-1" style={{ height: 40, borderRadius: 10, border: "none", backgroundColor: "#A8401C", color: "#fff", fontWeight: 600, fontSize: 13, opacity: deleteBusy ? 0.6 : 1 }}
            >
              {deleteError ? "Retry" : deleteBusy ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function DraftProgress({
  startedAt,
  onCancel,
  error,
  busy,
  hasPreview,
}: {
  hasPreview: boolean;
  startedAt?: number;
  onCancel: () => void;
  error?: string | null;
  busy?: boolean;
}) {
  const fallbackStartRef = useRef(Date.now());
  const start = typeof startedAt === "number" && Number.isFinite(startedAt) ? startedAt : fallbackStartRef.current;
  const [elapsed, setElapsed] = useState(() => Math.max(0, Math.floor((Date.now() - start) / 1000)));
  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  return (
    <div style={{ marginTop: 6, padding: "7px 11px", boxShadow: "0 0 0 1px rgba(26,18,8,0.08)", borderRadius: 11, backgroundColor: "#FDFAF5" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <TypingDots label="Generating reply options" />
        <span style={{ fontSize: 12.5, fontFamily: "'DM Sans', sans-serif", color: "rgba(26,18,8,0.72)" }}>
          {hasPreview ? "Writing more options" : "Writing replies"}{elapsed >= 10 ? ` · ${elapsed}s` : "…"}
          {!hasPreview && <span style={{ color: "rgba(26,18,8,0.46)" }}> · you can keep chatting</span>}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          style={{ marginLeft: "auto", border: "none", background: "transparent", padding: "4px 6px", cursor: busy ? "default" : "pointer", color: "#A8401C", fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontWeight: 600, opacity: busy ? 0.55 : 1 }}
        >
          {busy ? "Stopping…" : "Cancel"}
        </button>
      </div>
      {error && <p role="alert" style={{ marginTop: 4, fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginBottom: 0 }}>{error}</p>}
    </div>
  );
}
