import { AnimatePresence, motion } from "motion/react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { R2Image } from "../ui/R2Image";
import { haptics } from "../../utils/haptics";

const SIDE_CHIPS = [
  "My texts are on the left",
  "My texts are on the right",
  "Snapchat: Me = me",
];

export function ThreadContextModal({
  open,
  draft,
  initial,
  busy,
  error,
  onChangeDraft,
  onSave,
  onClose,
}: {
  open: boolean;
  draft: string;
  initial: string;
  busy: boolean;
  error: string | null;
  onChangeDraft: (next: string | ((cur: string) => string)) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="thread-note-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          style={{ position: "fixed", inset: 0, zIndex: 92, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
          onClick={() => { if (!busy && draft.trim() === initial.trim()) onClose(); }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Thread context note"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
            style={{ width: "100%", maxWidth: 390, backgroundColor: "#FDFAF5", borderRadius: 16, padding: 16, boxShadow: "0 14px 40px rgba(26,18,8,0.2)" }}
          >
            <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: 600, letterSpacing: "-0.015em", color: "#1A1208", margin: 0 }}>Thread context</h3>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.58)", marginTop: 3 }}>
              Background just for this chat — who it’s about, screenshot side corrections, or what you want.
            </p>
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              {SIDE_CHIPS.map((chip) => {
                const active = draft.includes(chip);
                return (
                  <button
                    key={chip}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      haptics.light();
                      onChangeDraft((cur) => {
                        if (cur.includes(chip)) return cur.replace(chip, "").replace(/\s*\n\s*\n/g, "\n").trim();
                        const next = cur.trim() ? `${cur.trim()}\n${chip}` : chip;
                        return next.slice(0, 500);
                      });
                    }}
                    className="cursor-pointer rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors"
                    style={{
                      border: "none",
                      backgroundColor: active ? "#1A1208" : "#F5EFE6",
                      color: active ? "#FDFAF5" : "rgba(26,18,8,0.72)",
                      boxShadow: active ? "none" : "0 0 0 1px rgba(26,18,8,0.09)",
                    }}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
            <textarea
              autoFocus
              rows={3}
              maxLength={500}
              disabled={busy}
              value={draft}
              onChange={(e) => onChangeDraft(e.target.value)}
              placeholder="e.g., Maya from Hinge, met last Friday, keep it low-key…"
              style={{ width: "100%", marginTop: 10, borderRadius: 10, border: "1px solid #E8E0D4", padding: "8px 10px", fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "#1A1208", backgroundColor: "#fff", resize: "vertical" }}
            />
            {error && (
              <p role="alert" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#A8401C", marginTop: 4 }}>{error}</p>
            )}
            <div className="flex gap-2 mt-3">
              <button type="button" disabled={busy} onClick={onClose} className="cursor-pointer flex-1" style={{ height: 36, borderRadius: 9, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, color: "#1A1208", opacity: busy ? 0.5 : 1 }}>Cancel</button>
              <button
                type="button"
                disabled={busy}
                onClick={onSave}
                className="cursor-pointer flex-1"
                style={{ height: 36, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13, fontWeight: 600, opacity: busy ? 0.6 : 1 }}
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function LeaveIncognitoModal({
  open,
  restart,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  restart: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="leave-incognito-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          style={{ position: "fixed", inset: 0, zIndex: 90, backgroundColor: "rgba(26,18,8,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
          onClick={onCancel}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={restart ? "Start a new incognito chat" : "Leave incognito chat"}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}
            style={{ width: "100%", maxWidth: 380, backgroundColor: "#FDFAF5", borderRadius: 14, padding: 16 }}
          >
            <h3 style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 16, fontWeight: 700, color: "#1A1208" }}>{restart ? "Start a new incognito chat?" : "Leave incognito chat?"}</h3>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 14, color: "rgba(26,18,8,0.6)", marginTop: 8 }}>
              {restart ? "This clears the current incognito chat. Messages, draft, and images are discarded." : "This chat won’t be saved. Leaving discards it."}
            </p>
            <div className="flex gap-2 mt-4">
              <button type="button" autoFocus onClick={onCancel} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 9, border: "1px solid #E8E0D4", background: "transparent", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600, color: "#1A1208" }}>{restart ? "Cancel" : "Stay"}</button>
              <button type="button" onClick={onConfirm} className="cursor-pointer flex-1" style={{ height: 38, borderRadius: 9, border: "none", backgroundColor: "#A8401C", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 14, fontWeight: 600 }}>{restart ? "Start new chat" : "Leave chat"}</button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function ChatLightboxModal({
  lightbox,
  onChangeIndex,
  onClose,
}: {
  lightbox: { keys: string[]; idx: number } | null;
  onChangeIndex: (idx: number) => void;
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {lightbox && lightbox.keys[lightbox.idx] && (
        <motion.div
          key="chat-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Image ${lightbox.idx + 1} of ${lightbox.keys.length}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          style={{ position: "fixed", inset: 0, zIndex: 95, backgroundColor: "rgba(26,18,8,0.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            style={{ position: "relative", width: "min(92vw, 504px)", maxWidth: "92vw", backgroundColor: "#FDFAF5", borderRadius: 18, padding: 12 }}
          >
            <div style={{ position: "relative", width: "100%" }}>
              <div style={{ width: "100%", height: "min(62vh, 520px)", borderRadius: 12, overflow: "hidden", backgroundColor: "#F5EFE6" }}>
                <R2Image srcOrKey={lightbox.keys[lightbox.idx]} alt={`Chat screenshot ${lightbox.idx + 1}`} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 12, display: "block" }} />
              </div>
              {lightbox.keys.length > 1 && lightbox.idx > 0 && (
                <button
                  type="button"
                  onClick={() => onChangeIndex(lightbox.idx - 1)}
                  aria-label="Previous image"
                  className="cursor-pointer flex items-center justify-center rounded-full"
                  style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", zIndex: 2, width: 44, height: 44, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none", boxShadow: "0 2px 8px rgba(0,0,0,0.18)" }}
                >
                  <ChevronLeft size={20} />
                </button>
              )}
              {lightbox.keys.length > 1 && lightbox.idx < lightbox.keys.length - 1 && (
                <button
                  type="button"
                  onClick={() => onChangeIndex(lightbox.idx + 1)}
                  aria-label="Next image"
                  className="cursor-pointer flex items-center justify-center rounded-full"
                  style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", zIndex: 2, width: 44, height: 44, backgroundColor: "rgba(26,18,8,0.68)", color: "#fff", border: "none", boxShadow: "0 2px 8px rgba(0,0,0,0.18)" }}
                >
                  <ChevronRight size={20} />
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 mt-3">
              {lightbox.keys.length > 1 ? (
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, fontWeight: 600, color: "rgba(26,18,8,0.6)", paddingLeft: 4 }}>
                  {lightbox.idx + 1} / {lightbox.keys.length}
                </span>
              ) : <span />}
              <button type="button" onClick={onClose} className="cursor-pointer px-5" style={{ height: 44, borderRadius: 12, border: "none", backgroundColor: "#1A1208", color: "#fff", fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, fontWeight: 600 }}>Close</button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
