export type Tone = "Real" | "Smooth" | "Playful" | "Bold" | "Your Style";

interface ToneRailProps {
  toneOptions: readonly { key: Tone; help: string | null }[];
  activeTone: Tone;
  onSelectTone: (key: Tone) => void;
}

// Callers supply usable tones only. A single tone needs no selector.
export function ToneRail({ toneOptions, activeTone, onSelectTone }: ToneRailProps) {
  if (toneOptions.length < 2) return null;
  return (
    <div className="kai-tones" role="group" aria-label="Reply tone">
      {toneOptions.map(({ key, help }) => (
        <button
          key={key}
          type="button"
          aria-pressed={activeTone === key}
          aria-description={help || undefined}
          title={help || undefined}
          onClick={() => { if (key !== activeTone) onSelectTone(key); }}
        >
          {key}
        </button>
      ))}
    </div>
  );
}
