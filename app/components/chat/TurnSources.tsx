import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, ChevronDown, Globe } from "lucide-react";
import type { ChatSource } from "../../../services/chatApi";

export function formatSourceHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

/** Server-returned source links for sourced search turns (quiet hairline pill that unfolds into a single grouped list). */
export function TurnSources({ sources }: { sources?: ChatSource[] }) {
  const [open, setOpen] = useState(false);
  const valid = (sources || []).filter((source) => /^https?:\/\//i.test(source.url)).slice(0, 4);
  if (!valid.length) return null;

  const hosts = Array.from(new Set(valid.map((s) => formatSourceHost(s.url)).filter(Boolean)));
  const countLabel = `${valid.length} source${valid.length === 1 ? "" : "s"}`;
  const hostPreview = hosts.length === 1 ? hosts[0] : hosts.length > 1 ? `${hosts[0]} +${hosts.length - 1}` : "";

  return (
    <div style={{ marginTop: 6, maxWidth: "min(88%, 360px)" }}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${countLabel}: ${open ? "hide" : "show"} sources`}
        className="cursor-pointer inline-flex items-center gap-1.5 rounded-full transition-all active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A8401C]"
        style={{
          height: 24,
          padding: "0 8px 0 7px",
          border: "none",
          backgroundColor: open ? "#F5E8E0" : "rgba(253,250,245,0.78)",
          boxShadow: open ? "0 0 0 1px rgba(168,64,28,0.22)" : "0 0 0 1px rgba(26,18,8,0.08)",
          fontFamily: "'DM Sans', sans-serif",
          fontSize: 11.5,
          fontWeight: 500,
          color: open ? "#9E3B1A" : "#6B5E52",
        }}
      >
        <Globe size={11} strokeWidth={2} aria-hidden="true" style={{ opacity: open ? 0.9 : 0.7, flexShrink: 0 }} />
        <span>{countLabel}</span>
        {hostPreview && (
          <span
            aria-hidden="true"
            className="truncate"
            style={{
              maxWidth: 140,
              fontSize: 11,
              color: open ? "rgba(158,59,26,0.72)" : "rgba(26,18,8,0.42)",
            }}
          >
            · {hostPreview}
          </span>
        )}
        <ChevronDown
          size={11}
          strokeWidth={2.2}
          aria-hidden="true"
          style={{
            flexShrink: 0,
            opacity: 0.65,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="sources-panel"
            aria-label="Sources"
            role="group"
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{ opacity: 1, height: "auto", marginTop: 6 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "hidden" }}
          >
            <div
              className="overflow-hidden"
              style={{
                borderRadius: 11,
                backgroundColor: "#FDFAF5",
                boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 1px 3px rgba(26,18,8,0.04)",
              }}
            >
              {valid.map((source, idx) => {
                const host = formatSourceHost(source.url);
                const title = (source.title || "").trim() || host || source.url;
                return (
                  <a
                    key={`${source.url}-${idx}`}
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center gap-2 transition-colors hover:bg-[#F7F1E8] active:bg-[#F3E9DC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#A8401C]"
                    style={{
                      padding: "7px 9px",
                      minHeight: 36,
                      borderTop: idx === 0 ? "none" : "1px solid rgba(26,18,8,0.06)",
                      textDecoration: "none",
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="shrink-0 flex items-center justify-center"
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        backgroundColor: "#F2EAE0",
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 10,
                        fontWeight: 600,
                        color: "#6B5E52",
                      }}
                    >
                      {idx + 1}
                    </span>
                    <span className="min-w-0 flex-1 block">
                      <span
                        className="block truncate"
                        style={{
                          fontFamily: "'DM Sans', sans-serif",
                          fontSize: 12.5,
                          fontWeight: 500,
                          lineHeight: 1.25,
                          color: "#1A1208",
                        }}
                      >
                        {title}
                      </span>
                      {host && host !== title && (
                        <span
                          className="block truncate"
                          style={{
                            fontFamily: "'DM Sans', sans-serif",
                            fontSize: 10.5,
                            lineHeight: 1.25,
                            color: "rgba(26,18,8,0.46)",
                            marginTop: 1,
                          }}
                        >
                          {host}
                        </span>
                      )}
                    </span>
                    <ArrowUpRight
                      size={13}
                      strokeWidth={2}
                      aria-hidden="true"
                      className="shrink-0 transition-transform group-hover:translate-x-[1px] group-hover:-translate-y-[1px]"
                      style={{ color: "rgba(26,18,8,0.34)" }}
                    />
                  </a>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
