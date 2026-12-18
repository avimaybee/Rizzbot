// Local-only blind comparisons. Run with node tests/review.mjs <round.jsonl> [port].
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { createHash, randomInt } from "node:crypto";
const [, , file, port = "4197"] = process.argv;
const rows = readFileSync(file, "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
  .sort((a, b) => a.id - b.id);
if (
  rows.length % 2 ||
  rows.some(
    (x, i) => x.id !== i || x.userContent !== rows[i - (i % 2)].userContent,
  )
)
  throw Error("Expected consecutive matched pairs");
const key = createHash("sha256")
  .update(JSON.stringify(rows))
  .digest("hex")
  .slice(0, 16);
const path = file + "." + key + ".votes.json";
function lines(row) {
  if (row.turns) return row.answers;
  if (row.kind === "Edit")
    return JSON.parse(row.text).variations.map((v) =>
      v.bubbles.map((b) => b.text).join("\n"),
    );
  if (row.kind !== "Choices") return [row.text];
  return Object.values(JSON.parse(row.text))
    .flat()
    .map((item) =>
      [item.bubbles ?? item]
        .flat()
        .map((b) => b.text ?? b)
        .join("\n"),
    );
}
const pairs = rows
  .filter((r) => r.id % 2 === 0)
  .map((r, i) => ({
    q: r.userContent,
    turns: r.turns,
    kind: r.kind,
    answers: [lines(r), lines(rows[2 * i + 1])],
  }));
const saved = existsSync(path)
  ? JSON.parse(readFileSync(path, "utf8"))
  : {
      key,
      items: pairs.map(() => ({
        flip: randomInt(2),
        vote: "",
        stars: [],
        note: "",
      })),
      revealed: false,
      index: 0,
      revision: 0,
    };
function persist() {
  writeFileSync(path + ".tmp", JSON.stringify(saved, null, 2));
  renameSync(path + ".tmp", path);
}
if (!existsSync(path)) persist();
const render = () =>
  readFileSync(new URL("./review.html", import.meta.url), "utf8").replace(
    "REVIEW_PAYLOAD",
    () => JSON.stringify({ pairs, saved }).replaceAll("<", "\\u003c"),
  );
writeFileSync(file + ".html", render());
const host = "127.0.0.1:" + port;
createServer(async (req, res) => {
  const end = (status, text = "") => {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
    });
    res.end(text);
  };
  if (req.headers.host !== host) return end(403);
  if (req.method === "GET" && req.url === "/") return end(200, render());
  if (
    req.method !== "POST" ||
    req.url !== "/save" ||
    req.headers.origin !== "http://" + host ||
    req.headers["content-type"] !== "application/json"
  )
    return end(403);
  try {
    let raw = "";
    req.setEncoding("utf8");
    for await (const part of req) {
      raw += part;
      if (raw.length > 150000) return end(413);
    }
    const data = JSON.parse(raw);
    if (data.key !== key || data.revision !== saved.revision) return end(409);
    if (
      data.items.length !== pairs.length ||
      data.items.some(
        (a, i) =>
          a.flip !== saved.items[i].flip ||
          !["", "A", "B", "Tie", "Neither"].includes(a.vote) ||
          typeof a.note !== "string" ||
          a.note.length > 600 ||
          !Array.isArray(a.stars) ||
          a.stars.some((x) => !/^([AB])-\d+$/.test(x)),
      )
    )
      return end(400);
    if (
      !Number.isInteger(data.index) ||
      !pairs[data.index] ||
      typeof data.revealed !== "boolean" ||
      (data.revealed && data.items.some((x) => !x.vote))
    )
      return end(400);
    const old = { ...saved };
    Object.assign(saved, {
      items: data.items,
      index: data.index,
      revealed: data.revealed,
      revision: saved.revision + 1,
    });
    try {
      persist();
    } catch {
      Object.assign(saved, old);
      return end(500);
    }
    end(200, String(saved.revision));
  } catch {
    end(400);
  }
}).listen(Number(port), "127.0.0.1", () => console.log("http://" + host, path));
