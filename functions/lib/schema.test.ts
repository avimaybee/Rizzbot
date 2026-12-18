import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { ensureAppSchema } from "../api/schema";

function makeDb(sqlite: Database, counter: { prepare: number; run: number }) {
  return {
    prepare(sql: string) {
      counter.prepare++;
      let values: any[] = [];
      const query: any = {
        bind(...input: any[]) {
          values = input;
          return query;
        },
        async run() {
          counter.run++;
          sqlite.query(sql).run(...values);
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          return sqlite.query(sql).get(...values) ?? null;
        },
        async all() {
          return { results: sqlite.query(sql).all(...values) };
        },
      };
      return query;
    },
  };
}

describe("ensureAppSchema", () => {
  test("runs the full idempotent schema once and uses the version marker afterwards", async () => {
    const sqlite = new Database(":memory:");
    const first = { prepare: 0, run: 0 };
    const db1 = makeDb(sqlite, first);
    await ensureAppSchema(db1 as any);
    expect(first.run).toBeGreaterThan(50);
    expect(sqlite.query("SELECT value FROM app_meta WHERE key='schema_version'").get()).toBeTruthy();

    // Same isolate/object is memoized by the WeakMap.
    const again = { prepare: 0, run: 0 };
    Object.assign(db1, makeDb(sqlite, again));
    await ensureAppSchema(db1 as any);
    expect(again.prepare).toBe(0);

    // A fresh request wrapper/isolate only runs one version lookup.
    const second = { prepare: 0, run: 0 };
    const db2 = makeDb(sqlite, second);
    await ensureAppSchema(db2 as any);
    expect(second.run).toBe(0);
    expect(second.prepare).toBe(1);
    sqlite.close();
  });
});
