// Pricing USD per token (Ember, Nov 2026 docs in AGENTS.md)
const M = 1_000_000;
const RATES = {
  standard: { input: 0.1 / M, cached: 0.004 / M, output: 0.5 / M },
  large: { input: 0.3 / M, cached: 0.012 / M, output: 1.5 / M },
};
export const LARGE_THRESHOLD = 200_000;

export function estimateCost(inputTokens: number, outputTokens: number, cachedTokens = 0): number {
  const r = inputTokens > LARGE_THRESHOLD ? RATES.large : RATES.standard;
  return inputTokens * r.input + cachedTokens * r.cached + outputTokens * r.output;
}

export class BudgetExceeded extends Error {
  override name = "BudgetExceeded";
}

export interface LedgerEntry {
  label: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cost: number;
  spentTotal: number;
}

/** Tracks spend against the hackathon cap. Persisted via store if needed. */
export class Ledger {
  spent = 0;
  readonly trace: LedgerEntry[] = [];
  private held = 0;

  constructor(
    readonly cap = 9.0,
    private readonly onRecord?: (label: string, cost: number) => void,
  ) {}

  reserve(est: number): () => void {
    if (this.spent + this.held + est > this.cap) {
      throw new BudgetExceeded(`Budget cap $${this.cap.toFixed(2)} would be exceeded`);
    }
    this.held += est;
    let released = false;
    return () => {
      if (!released) this.held -= est;
      released = true;
    };
  }

  record(label: string, inputTokens: number, outputTokens: number, cachedTokens = 0): number {
    const cost = estimateCost(inputTokens, outputTokens, cachedTokens);
    this.spent += cost;
    this.trace.push({ label, inputTokens, outputTokens, cachedTokens, cost, spentTotal: this.spent });
    this.onRecord?.(label, cost);
    return cost;
  }

  get remaining(): number {
    return Math.max(0, this.cap - this.spent);
  }
}
