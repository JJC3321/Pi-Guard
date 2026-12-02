import { Ledger } from "../src/budget.js";
import type { Config } from "../src/config.js";
import { type ChatClient, type ChatMessage, DecisionEngine } from "../src/ember/index.js";
import type { Led } from "../src/led.js";
import type { PiHole, PiHoleQuery } from "../src/pihole.js";
import { Store } from "../src/store.js";
import type { Stack } from "../src/watchdog.js";

const TRACKER_WORDS = ["tracker", "telemetry", "analytics", "metrics", "ads", "beacon", "pixel"];

/** Offline stand-in: tests never spend credits. Returns scripted replies, else guesses from domain words. */
export class FakeEmber implements ChatClient {
  calls = 0;

  constructor(
    readonly ledger = new Ledger(),
    private readonly scripted?: string[],
  ) {}

  async chat(messages: ChatMessage[], label = "chat"): Promise<string> {
    this.calls += 1;
    this.ledger.record(label, 10, 2);
    if (this.scripted) return this.scripted[Math.min(this.calls - 1, this.scripted.length - 1)];
    const text = messages.map((m) => m.content).join(" ").toLowerCase();
    const isTracker = TRACKER_WORDS.some((w) => text.includes(`${w}.`));
    if (text.includes("rate privacy risk")) return isTracker ? "C" : "A";
    return isTracker ? "B" : "A";
  }

  async search(): Promise<string> {
    return "fake search result";
  }
}

export class FakePiHole implements PiHole {
  readonly blocked: string[] = [];

  constructor(private readonly queries: PiHoleQuery[] = []) {}

  async recentQueries(limit = 20): Promise<PiHoleQuery[]> {
    return this.queries.slice(0, limit);
  }

  async block(domain: string): Promise<void> {
    this.blocked.push(domain);
  }

  async unblock(domain: string): Promise<void> {
    const i = this.blocked.indexOf(domain);
    if (i >= 0) this.blocked.splice(i, 1);
  }
}

export class FakeLed implements Led {
  readonly states: boolean[] = [];

  async blink(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) this.states.push(true, false);
  }
}

export function fakeStack(cfg: Config, queries: PiHoleQuery[] = []): Stack {
  const store = new Store(cfg.dbPath);
  const ledger = new Ledger(cfg.budgetCap, (label, cost) => store.logSpend(label, cost));
  ledger.spent = store.totalSpend();
  const client = new FakeEmber(ledger);
  return { store, ledger, client, pihole: new FakePiHole(queries), led: new FakeLed(), engine: new DecisionEngine(client) };
}
