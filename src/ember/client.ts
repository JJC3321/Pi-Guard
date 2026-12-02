import { estimateCost, Ledger } from "../budget.js";

export class LogprobsUnsupported extends Error {
  override name = "LogprobsUnsupported";
}

export class EmberError extends Error {
  override name = "EmberError";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type ChatParams = Record<string, unknown> & { max_completion_tokens?: number };

export interface ChatClient {
  readonly ledger: Ledger;
  chat(messages: ChatMessage[], label?: string, params?: ChatParams): Promise<string>;
  search(query: string, label?: string): Promise<string>;
}

type Fetch = typeof fetch;

const TIMEOUT_MS = 60_000;
const OUTPUT_RESERVE = 4096;

interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

/** All Ember calls go through here: reserves budget, records ledger trace. */
export class EmberClient implements ChatClient {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey = "",
    baseUrl = "https://api.meta.ai/v1",
    readonly model = "muse-ember-1.0",
    readonly ledger = new Ledger(),
    private readonly fetchFn: Fetch = fetch,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async post(path: string, body: object, maxOutput: number): Promise<{ status: number; text: string }> {
    const release = this.ledger.reserve(estimateCost(Math.ceil(JSON.stringify(body).length / 4), maxOutput));
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      const r = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: r.status, text: await r.text() };
    } finally {
      release();
    }
  }

  async chat(messages: ChatMessage[], label = "chat", params: ChatParams = {}): Promise<string> {
    const r = await this.post("/chat/completions", { model: this.model, messages, ...params },
      params.max_completion_tokens ?? OUTPUT_RESERVE);
    if (r.status === 400 && r.text.includes("logprobs")) throw new LogprobsUnsupported(r.text);
    if (r.status !== 200) throw new EmberError(`Ember ${r.status}: ${r.text.slice(0, 500)}`);
    const data = JSON.parse(r.text) as { choices?: { message?: { content?: string } }[]; usage?: Usage };
    const u = data.usage ?? {};
    this.ledger.record(label, u.prompt_tokens ?? 0, u.completion_tokens ?? 0,
      u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0);
    return data.choices?.[0]?.message?.content ?? "";
  }

  async search(query: string, label = "search"): Promise<string> {
    const r = await this.post("/responses", { model: this.model, input: query, tools: [{ type: "web_search" }] },
      OUTPUT_RESERVE);
    if (r.status !== 200) throw new EmberError(`Ember search ${r.status}: ${r.text.slice(0, 500)}`);
    const data = JSON.parse(r.text) as { output_text?: string; output?: { text?: string }[]; usage?: Usage };
    const u = data.usage ?? {};
    this.ledger.record(label, u.input_tokens ?? 0, u.output_tokens ?? 0);
    return data.output_text || (data.output ?? []).map((b) => b?.text ?? "").join(" ");
  }
}
