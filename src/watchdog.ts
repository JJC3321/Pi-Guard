import { Ledger } from "./budget.js";
import { type Config, inQuietHours } from "./config.js";
import { type ChatClient, DecisionEngine, EmberClient } from "./ember/index.js";
import { type Led, SysfsLed } from "./led.js";
import { type PiHole, PiHoleClient, type PiHoleQuery, isJudgeable, queryDomain } from "./pihole.js";
import { type Decision, DETAIL, Store } from "./store.js";

export interface Stack {
  store: Store;
  ledger: Ledger;
  client: ChatClient;
  pihole: PiHole;
  led: Led;
  engine: DecisionEngine;
}

export function buildStack(cfg: Config): Stack {
  const store = new Store(cfg.dbPath);
  const ledger = new Ledger(cfg.budgetCap, (label, cost) => store.logSpend(label, cost));
  ledger.spent = store.totalSpend();
  const client = new EmberClient(cfg.modelApiKey, cfg.apiBase, cfg.model, ledger);
  const pihole = new PiHoleClient(cfg.piholeUrl, cfg.piholePassword);
  const led = new SysfsLed();
  return { store, ledger, client, pihole, led, engine: new DecisionEngine(client) };
}

export interface TickResult {
  domain: string;
  decision: Decision;
  score: number;
}

export const errorMessage = (e: unknown): string => {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const cause = err?.cause?.code ?? err?.cause?.message;
  return `${err?.message ?? String(e)}${cause ? ` (${cause})` : ""}`;
};

const SEQ_KEY = "pihole_last_seq";
const seq = (q: PiHoleQuery): number | undefined => q.id ?? q.time;

export class Watchdog {
  readonly stack: Stack;
  readonly cache: Map<string, { decision: Decision; score: number }>;
  lastError: string | null = null;
  private lastSeq: number;

  constructor(
    readonly cfg: Config,
    stack?: Stack,
  ) {
    this.stack = stack ?? buildStack(cfg);
    this.cache = this.stack.store.verdicts();
    this.lastSeq = Number(this.stack.store.getState(SEQ_KEY) ?? -Infinity);
  }

  async tick(now = new Date()): Promise<TickResult[]> {
    const { pihole, store } = this.stack;
    let queries: PiHoleQuery[];
    try {
      queries = await pihole.recentQueries();
      this.lastError = null;
    } catch (e) {
      this.lastError = errorMessage(e).slice(0, 240);
      throw e;
    }
    const seqs = queries.map(seq).filter((s): s is number => s !== undefined);
    if (seqs.length && Math.max(...seqs) < this.lastSeq) this.lastSeq = -Infinity;
    const newer = queries.filter((q) => seq(q) === undefined || seq(q)! > this.lastSeq);
    for (const q of newer) this.lastSeq = Math.max(this.lastSeq, seq(q) ?? -Infinity);
    if (Number.isFinite(this.lastSeq)) store.setState(SEQ_KEY, String(this.lastSeq));
    const fresh = newer
      .filter((q) => isJudgeable(queryDomain(q)))
      .sort((a, b) => (seq(a) ?? 0) - (seq(b) ?? 0));

    const quiet = inQuietHours(this.cfg.quietHours, now.getHours());
    const results: TickResult[] = [];
    for (const q of fresh) {
      const domain = queryDomain(q);
      // log every hit so the dashboard live-feed shows traffic volume;
      // only pay Ember for first-seen domains (cache repeats).
      const { decision, score, detail } = quiet
        ? { decision: "A" as const, score: 0, detail: DETAIL.quiet }
        : await this.judge(domain);
      store.logEvent(domain, decision, score, detail);
      results.push({ domain, decision, score });
    }
    return results;
  }

  private async judge(domain: string): Promise<TickResult & { detail: string }> {
    const hit = this.cache.get(domain);
    if (hit) return { domain, ...hit, detail: DETAIL.cached };
    const { engine, pihole, led } = this.stack;
    try {
      const decision = await engine.noul(domain);
      const score = decision === "B" ? await engine.score(domain) : 1;
      this.cache.set(domain, { decision, score });
      if (decision === "B") {
        await pihole.block(domain).catch((e) => console.warn(`pihole block ${domain} failed: ${errorMessage(e)}`));
        void led.blink(2);
      }
      return { domain, decision, score, detail: DETAIL.ember };
    } catch (e) {
      // Ember unavailable (no key, budget, network): still surface the traffic
      // as A/0 so the feed is not empty.
      return { domain, decision: "A", score: 0, detail: `ember-failed:${errorMessage(e).slice(0, 80)}` };
    }
  }
}
