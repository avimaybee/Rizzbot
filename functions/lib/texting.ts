// Apply only to generated wording, never to quote targets or source bubbles.
export function textingPunctuation(text: string) {
  if (!text.includes("—")) return text;
  return text.replace(/([.!?,:;]?)[ \t]*—[ \t]*/g, (_, end) => (end || ",") + " ");
}

// Hold only trailing spaces so a separator can arrive in its own token.
export function textingStream(write: (chunk: string) => Promise<void>) {
  let pending = "";
  let last = "";
  return async (chunk: string) => {
    const value = pending + chunk;
    let end = value.length;
    while (end && /[ \t]/.test(value[end - 1])) end--;
    if (value[end - 1] === "—") {
      end--;
      while (end && /[ \t]/.test(value[end - 1])) end--;
    }
    pending = value.slice(end);
    if (!end) return;
    const ready = textingPunctuation(last + value.slice(0, end)).slice(last.length);
    last = ready.slice(-1);
    await write(ready);
  };
}

// A router can emit "Call <tool> ..." as a separate line just before its
// actual tool call. Hold only a possible command prefix across stream chunks.
export function toolAwareStream(names: string[], write: (chunk: string) => Promise<void>) {
  const commands = names.map(name => "call " + name.toLowerCase());
  let pending = "";
  let atStart = true;
  let hidden = false;
  return async (chunk: string, final = false) => {
    if (hidden) return;
    const value = pending + chunk;
    pending = "";
    const lines = value.split("\n");
    let output = "";
    for (const [i, line] of lines.entries()) {
      const last = i === lines.length - 1;
      if (atStart) {
        const prefix = line.trimStart().toLowerCase();
        if (commands.some(cmd => prefix.startsWith(cmd))) {
          hidden = true;
          break;
        }
        if (last && !final && commands.some(cmd => cmd.startsWith(prefix))) {
          pending = line;
          break;
        }
      }
      output += line + (last ? "" : "\n");
      atStart = !last;
    }
    if (output) await write(output);
  };
}
