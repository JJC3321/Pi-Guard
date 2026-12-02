import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Ledger } from "./budget.js";
import type { Config } from "./config.js";
import { EmberClient } from "./ember/index.js";
import { Store } from "./store.js";
import { errorMessage } from "./watchdog.js";

/** Live Ember probe: one tiny chat call. Costs ~$0.0001. Writes out/probe.json. */
export async function runProbe(cfg: Config, out = "out/probe.json"): Promise<Record<string, unknown>> {
  mkdirSync(dirname(out), { recursive: true });
  const store = new Store(cfg.dbPath);
  const ledger = new Ledger(cfg.budgetCap, (label, cost) => store.logSpend(label, cost));
  ledger.spent = store.totalSpend();
  const client = new EmberClient(cfg.modelApiKey, cfg.apiBase, cfg.model, ledger);
  let result: Record<string, unknown> = { model: cfg.model, ok: false };
  try {
    const reply = await client.chat([{ role: "user", content: "Reply with exactly: A" }], "probe",
      { max_completion_tokens: 8 });
    result = { ...result, ok: true, reply, trace: ledger.trace };
  } catch (e) {
    result.error = errorMessage(e).slice(0, 500);
  }
  result.spent = ledger.trace.reduce((s, t) => s + t.cost, 0);
  result.spent_total = ledger.spent;
  writeFileSync(out, JSON.stringify(result, null, 2));
  store.close();
  return result;
}
