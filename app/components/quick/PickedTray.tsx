import type React from "react";
import { Check, Copy, X } from "lucide-react";

export interface PickedItem {
  key: string;
  tone: string;
  text: string;
}

interface PickedTrayProps {
  items: PickedItem[];
  copied: boolean;
  onCopyAll: () => void;
  onRemove: (key: string) => void;
  onClear: () => void;
}

export const PickedTray: React.FC<PickedTrayProps> = ({
  items,
  copied,
  onCopyAll,
  onRemove,
  onClear,
}) => {
  if (items.length === 0) return null;

  return (
    <section
      aria-label="Picked lines"
      className="mt-2 rounded-[12px] bg-[#FDFAF5] p-3"
      style={{ boxShadow: "0 0 0 1px rgba(26, 18, 8, 0.085), 0 1px 3px rgba(26, 18, 8, 0.035)" }}
    >
      <div className="flex items-center justify-between gap-2 mb-2 pb-1.5 border-b border-[#E8E0D4]">
        <span className="text-[10.5px] uppercase tracking-[0.09em] text-[#9E3B1A] font-semibold" style={{ fontFamily: "'DM Sans', sans-serif" }}>
          Picked lines · {items.length}
        </span>
        <button
          type="button"
          onClick={onClear}
          className="cursor-pointer inline-flex items-center justify-center text-[11.5px] font-medium text-[rgba(26,18,8,0.52)] hover:text-[#1A1208] transition-colors rounded-md px-1.5"
          style={{ background: "none", border: "none", fontFamily: "'DM Sans', sans-serif", height: 24 }}
        >
          Clear
        </button>
      </div>

      <div className="space-y-1.5 overflow-y-auto" style={{ maxHeight: 200 }}>
        {items.map((item) => (
          <div
            key={item.key}
            className="flex items-start gap-2 rounded-[9px] bg-[#F5EFE6] px-2.5 py-1.5"
            style={{ boxShadow: "0 0 0 1px rgba(26,18,8,0.07)" }}
          >
            <span
              className="shrink-0 text-[9.5px] uppercase tracking-[0.06em] font-semibold text-[#9E3B1A] mt-0.5"
              style={{ fontFamily: "'DM Sans', sans-serif" }}
            >
              {item.tone}
            </span>
            <p className="flex-1 text-[13px] leading-[1.4] text-[#1A1208] whitespace-pre-wrap break-words m-0" style={{ fontFamily: "'DM Sans', sans-serif" }}>
              {item.text}
            </p>
            <button
              type="button"
              onClick={() => onRemove(item.key)}
              aria-label="Remove picked line"
              className="cursor-pointer shrink-0 flex items-center justify-center rounded-md text-[rgba(26,18,8,0.42)] hover:text-[#1A1208] hover:bg-black/5 transition-colors"
              style={{ background: "none", border: "none", width: 24, height: 24, padding: 0 }}
            >
              <X size={12} strokeWidth={2.2} />
            </button>
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={onCopyAll}
        className="w-full cursor-pointer inline-flex items-center justify-center gap-1.5 rounded-[9px] font-semibold transition-all active:scale-[0.99]"
        style={{
          marginTop: 8,
          height: 34,
          backgroundColor: copied ? "#EAF0EA" : "#F5E8E0",
          color: copied ? "#3B5B3F" : "#9E3B1A",
          fontFamily: "'DM Sans', sans-serif",
          fontSize: 12.5,
          border: "none",
          boxShadow: copied ? "0 0 0 1px rgba(59,91,63,0.22)" : "0 0 0 1px rgba(168,64,28,0.16)",
        }}
      >
        {copied ? <Check size={14} strokeWidth={2.5} /> : <Copy size={13} strokeWidth={2} />}
        <span>{copied ? "Copied combined" : `Copy combined (${items.length})`}</span>
      </button>
    </section>
  );
};
