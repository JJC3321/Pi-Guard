export interface PiHoleQuery {
  id?: number;
  time?: number;
  domain?: string;
  name?: string;
}

export interface PiHole {
  recentQueries(limit?: number): Promise<PiHoleQuery[]>;
  block(domain: string): Promise<void>;
  unblock(domain: string): Promise<void>;
}

export const queryDomain = (q: PiHoleQuery): string => q.domain ?? q.name ?? "";

export const isJudgeable = (domain: string): boolean =>
  domain.includes(".") && !/\.(arpa|local|lan|home|internal)\.?$/i.test(domain) && !/^[\d.]+$/.test(domain);

type Fetch = typeof fetch;

const TIMEOUT_MS = 4000;

export class PiHoleError extends Error {
  override name = "PiHoleError";
}

/** Minimal Pi-hole v6 API client (password auth -> session id). */
export class PiHoleClient implements PiHole {
  readonly baseUrl: string;
  private sid: string | null = null;

  constructor(
    baseUrl: string,
    private readonly password = "",
    private readonly fetchFn: Fetch = fetch,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async send(method: string, path: string, body?: object): Promise<Response> {
    const r = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(this.sid ? { "X-FTL-SID": this.sid } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return r;
  }

  async login(): Promise<string> {
    this.sid = null;
    const r = await this.send("POST", "/api/auth", { password: this.password });
    if (!r.ok) throw new PiHoleError(`Pi-hole login ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const data = (await r.json()) as { session?: { sid?: string } };
    this.sid = data.session?.sid ?? "";
    return this.sid;
  }

  private async request(method: string, path: string, body?: object): Promise<Response> {
    if (this.sid === null && this.password) await this.login();
    let r = await this.send(method, path, body);
    if (r.status === 401 && this.password) {
      await this.login();
      r = await this.send(method, path, body);
    }
    if (!r.ok) throw new PiHoleError(`Pi-hole ${method} ${path} ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r;
  }

  async recentQueries(limit = 20): Promise<PiHoleQuery[]> {
    const r = await this.request("GET", `/api/queries?length=${limit}`);
    return ((await r.json()) as { queries?: PiHoleQuery[] }).queries ?? [];
  }

  async block(domain: string): Promise<void> {
    await this.request("POST", "/api/domains/deny/exact", { domain, comment: "PiGuard (Ember)" });
  }

  async unblock(domain: string): Promise<void> {
    await this.request("DELETE", `/api/domains/deny/exact/${encodeURIComponent(domain)}`);
  }
}

// Rotating pool so serve shows a live feed instead of two static rows.
