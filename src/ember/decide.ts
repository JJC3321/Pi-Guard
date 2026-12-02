import type { Decision } from "../store.js";
import { type ChatClient, type ChatMessage, LogprobsUnsupported } from "./client.js";

type Options = Record<string, string>;

/**
 * Logprob primitives: choice / noul / score. Option codes single-token (A/B/C...).
 * Ember rejects logprobs, so on LogprobsUnsupported it falls back to
 * self-consistency voting with k=5 samples.
 */
export class DecisionEngine {
  voting = false;

  constructor(
    readonly client: ChatClient,
    readonly k = 5,
  ) {}

  private prompt(question: string, options: Options): ChatMessage[] {
    const lines = Object.entries(options).map(([code, text]) => `${code}: ${text}`).join("\n");
    return [
      { role: "system", content: "Reply with exactly one option code, nothing else." },
      { role: "user", content: `${question}\n${lines}` },
    ];
  }

  async choice(question: string, options: Options): Promise<string> {
    if (!this.voting) {
      try {
        const ans = await this.client.chat(this.prompt(question, options), "decide", { logprobs: true, top_logprobs: 2 });
        return parse(ans, options);
      } catch (e) {
        if (!(e instanceof LogprobsUnsupported)) throw e;
        this.voting = true;
      }
    }
    return this.vote(question, options);
  }

  private async vote(question: string, options: Options): Promise<string> {
    const answers = await Promise.all(
      Array.from({ length: this.k }, () => this.client.chat(this.prompt(question, options), "decide-vote")),
    );
    const tally = new Map<string, number>();
    for (const a of answers) {
      const code = parse(a, options);
      tally.set(code, (tally.get(code) ?? 0) + 1);
    }
    return [...tally].reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0];
  }

  /** Return B (block) or A (allow) for a domain's privacy risk. */
  async noul(domain: string): Promise<Decision> {
    return (await this.choice(`Is ${domain} a privacy tracker or telemetry endpoint that should be blocked?`,
      { A: "allow", B: "block" })) as Decision;
  }

  async score(domain: string): Promise<number> {
    const code = await this.choice(`Rate privacy risk of ${domain}: A=low B=medium C=high`,
      { A: "low", B: "medium", C: "high" });
    return { A: 1, B: 2, C: 3 }[code as "A" | "B" | "C"];
  }
}

function parse(ans: string, options: Options): string {
  const up = (ans ?? "").trim().toUpperCase();
  const codes = Object.keys(options);
  return codes.find((c) => up.startsWith(c)) ?? codes[0];
}
