// Keep user-authored notes intact. Older examples give this thread local cadence,
// even when an unchanged suggestion is not suitable as a global voice sample.
export function withConfirmedSend(note: string, sent: string, learn: boolean) {
  const latest = JSON.stringify(sent.replace(/\s+/g, " ").trim().slice(0, 240));
  const previous: string[] = [];
  const manual = note
    .split("\n")
    .filter((line) => {
      const match = /^(?:Last|Earlier) sent: (".*")$/.exec(line);
      if (!match) return true;
      try {
        if (typeof JSON.parse(match[1]) !== "string") return true;
      } catch {
        return true;
      }
      if (learn && match[1] !== latest) previous.push(match[1]);
      return false;
    })
    .join("\n")
    .trim();
  const lines = [manual, "Last sent: " + latest].filter(Boolean);
  for (const item of [...new Set(previous)].slice(0, 2)) {
    const extra = "Earlier sent: " + item;
    if ([...lines, extra].join("\n").length <= 500) lines.push(extra);
  }
  return lines.join("\n");
}
