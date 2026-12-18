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
