import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Decision = "A" | "B";

export interface Event {
  id: number;
  ts: number;
  domain: string;
  decision: string;
  score: number;
  detail: string;
}

export const DETAIL = { ember: "ember", cached: "cached", quiet: "quiet" } as const;

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 10000");
    // WAL lets the web process read while the watchdog thread writes
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, ts REAL, domain TEXT, decision TEXT, score INT, detail TEXT)`);
    this.db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)");
    this.db.exec(`CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY, ts REAL, label TEXT, cost REAL)`);
  }

  logEvent(domain: string, decision: string, score = 0, detail = ""): void {
    this.db
      .prepare("INSERT INTO events (ts, domain, decision, score, detail) VALUES (?,?,?,?,?)")
      .run(Date.now() / 1000, domain, decision, score, detail);
  }

  recent(limit = 50): Event[] {
    return this.db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit) as unknown as Event[];
  }

  verdicts(): Map<string, { decision: Decision; score: number }> {
    const rows = this.db
      .prepare(`SELECT domain, decision, score FROM events WHERE id IN
        (SELECT MAX(id) FROM events WHERE detail = ? GROUP BY domain)`)
      .all(DETAIL.ember) as unknown as { domain: string; decision: Decision; score: number }[];
    return new Map(rows.map((r) => [r.domain, { decision: r.decision, score: r.score }]));
  }

  getState(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM state WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setState(key: string, value: string): void {
    this.db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  logSpend(label: string, cost: number): void {
    this.db.prepare("INSERT INTO ledger (ts, label, cost) VALUES (?,?,?)").run(Date.now() / 1000, label, cost);
  }

  totalSpend(): number {
    const r = this.db.prepare("SELECT COALESCE(SUM(cost), 0) AS total FROM ledger").get() as { total: number };
    return Number(r.total);
  }

  summary(): { events: number; blocked: number; spend: number } {
    const count = (sql: string) => Number((this.db.prepare(sql).get() as { n: number }).n);
    return {
      events: count("SELECT COUNT(*) AS n FROM events"),
      blocked: count("SELECT COUNT(*) AS n FROM events WHERE decision = 'B'"),
      spend: Math.round(this.totalSpend() * 1e6) / 1e6,
    };
  }

  close(): void {
    this.db.close();
  }
}
