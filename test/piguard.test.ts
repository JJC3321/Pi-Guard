import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BudgetExceeded, estimateCost, Ledger } from "../src/budget.js";
import { inQuietHours, makeConfig } from "../src/config.js";
import { DecisionEngine, EmberClient } from "../src/ember/index.js";
import { PiHoleClient } from "../src/pihole.js";
import { Store } from "../src/store.js";
import { Watchdog } from "../src/watchdog.js";
import { createApp } from "../src/web.js";
import { FakeEmber, FakePiHole, fakeStack } from "./fakes.js";

const tmpDb = () => join(mkdtempSync(join(tmpdir(), "piguard-")), "t.db");
const testConfig = (db = tmpDb()) => makeConfig({ quietHours: "none", dbPath: db });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("estimateCost uses the large-context rate above 200K input", () => {
  assert.ok(Math.abs(estimateCost(100_000, 0) - 0.01) < 1e-12);
  assert.ok(Math.abs(estimateCost(300_000, 0) - 0.09) < 1e-9);
});

test("ledger reserve refuses calls past the cap and holds in-flight estimates", () => {
  assert.throws(() => new Ledger(0.000001).reserve(estimateCost(1_000_000, 0)), BudgetExceeded);
  const led = new Ledger(1.0);
  const release = led.reserve(0.6);
  assert.throws(() => led.reserve(0.6), BudgetExceeded);
  release();
  led.reserve(0.6);
});

test("ledger record persists through onRecord and never throws", () => {
  const seen: number[] = [];
  const led = new Ledger(0, (_l, c) => seen.push(c));
  led.record("x", 1_000_000, 0);
  assert.equal(seen.length, 1);
  assert.ok(led.spent > 0);
});

test("decision engine parses fake choices", async () => {
  assert.equal(await new DecisionEngine(new FakeEmber(undefined, ["B"])).noul("tracker.example.com"), "B");
  assert.equal(await new DecisionEngine(new FakeEmber(undefined, ["C"])).score("x"), 3);
});

test("decision engine falls back to voting when logprobs are rejected", async () => {
  const fetchFn: typeof fetch = async (_url, init) => {
    if (String(init?.body).includes("logprobs")) return new Response('{"param": "logprobs"}', { status: 400 });
    return json({ choices: [{ message: { content: "A" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } });
  };
  const client = new EmberClient("k", undefined, undefined, new Ledger(), fetchFn);
  const engine = new DecisionEngine(client, 5);
  assert.equal(await engine.noul("www.example.org"), "A");
  assert.ok(engine.voting);
  assert.equal(client.ledger.trace.length, 5);
});

test("quiet hours handle ranges, wraparound, and none", () => {
  assert.ok(inQuietHours("0-6", 3));
  assert.ok(!inQuietHours("0-6", 12));
  assert.ok(inQuietHours("22-6", 23) && inQuietHours("22-6", 2) && !inQuietHours("22-6", 12));
  assert.ok(inQuietHours("13", 13));
  assert.ok(!inQuietHours("none", 3));
});

test("watchdog judges, blocks, logs and persists spend", async () => {
  const cfg = testConfig();
  const queries = [{ id: 1, domain: "tracker.example.com" }, { id: 2, domain: "www.example.com" }];
  const w = new Watchdog(cfg, fakeStack(cfg, queries));
  const results = await w.tick();
  assert.equal(results.length, 2);
  assert.equal(w.stack.store.summary().events, 2);
  assert.deepEqual((w.stack.pihole as FakePiHole).blocked, ["tracker.example.com"]);
  assert.ok(w.stack.store.totalSpend() > 0);
  assert.equal(new Watchdog(cfg, fakeStack(cfg)).cache.get("tracker.example.com")?.decision, "B");
});

test("watchdog only processes queries newer than the last poll", async () => {
  const pihole = new FakePiHole([{ id: 2, domain: "b.example.com" }, { id: 1, domain: "a.example.com" }]);
  const cfg = testConfig();
  const w = new Watchdog(cfg, { ...fakeStack(cfg), pihole });
  assert.deepEqual((await w.tick()).map((r) => r.domain), ["a.example.com", "b.example.com"]);
  assert.deepEqual(await w.tick(), []);
});

test("watchdog does not re-log old queries after a restart", async () => {
  const cfg = testConfig();
  const pihole = new FakePiHole([{ id: 7, domain: "a.example.com" }]);
  const stack = () => ({ ...fakeStack(cfg), pihole });
  assert.equal((await new Watchdog(cfg, stack()).tick()).length, 1);
  assert.equal((await new Watchdog(cfg, stack()).tick()).length, 0);
});

test("watchdog skips reverse lookups and local names", async () => {
  const pihole = new FakePiHole([
    { id: 1, domain: "22.0.168.192.in-addr.arpa" }, { id: 2, domain: "jj-pi" },
    { id: 3, domain: "printer.local" }, { id: 4, domain: "tracker.example.com" },
  ]);
  const cfg = testConfig();
  const w = new Watchdog(cfg, { ...fakeStack(cfg), pihole });
  assert.deepEqual((await w.tick()).map((r) => r.domain), ["tracker.example.com"]);
});

test("watchdog records Pi-hole errors for the dashboard", async () => {
  const cfg = testConfig();
  const base = fakeStack(cfg);
  const failing = new PiHoleClient("http://pihole.test", "", async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  });
  const w = new Watchdog(cfg, { ...base, pihole: failing });
  await assert.rejects(w.tick());
  assert.match(w.lastError ?? "", /ECONNREFUSED/);
});

test("pihole client logs in, re-auths on 401, and uses v6 deny endpoints", async () => {
  const calls: string[] = [];
  let sids = 0;
  const fetchFn: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const sid = (init?.headers as Record<string, string>)["X-FTL-SID"];
    calls.push(`${init?.method} ${path} ${sid ?? "-"}`);
    if (path === "/api/auth") return json({ session: { sid: `s${++sids}` } });
    if (sid === "s1" && path === "/api/queries") return json({}, 401);
    if (path === "/api/queries") return json({ queries: [{ id: 1, domain: "x.example.com" }] });
    return json({}, path.startsWith("/api/domains/deny/exact") ? 201 : 404);
  };
  const p = new PiHoleClient("http://pihole.test/", "pw", fetchFn);
  assert.deepEqual(await p.recentQueries(), [{ id: 1, domain: "x.example.com" }]);
  await p.block("x.example.com");
  await p.unblock("x.example.com");
  assert.deepEqual(calls, [
    "POST /api/auth -", "GET /api/queries s1", "POST /api/auth -", "GET /api/queries s2",
    "POST /api/domains/deny/exact s2", "DELETE /api/domains/deny/exact/x.example.com s2",
  ]);
});

test("web serves the dashboard and a read-only status API", async () => {
  const cfg = testConfig();
  const watchdog = new Watchdog(cfg, fakeStack(cfg, [{ id: 1, domain: "tracker.example.com" }]));
  await watchdog.tick();
  const server = createApp(cfg, watchdog);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/`)).status, 200);
    const data = (await (await fetch(`${base}/api/status`)).json()) as Record<string, unknown>;
    assert.ok(data.events === 1 && data.blocked === 1);
    // dashboard is read-only; Ember decides via watchdog
    const r = await fetch(`${base}/api/block`, { method: "POST", body: JSON.stringify({ domain: "x.example" }) });
    assert.equal(r.status, 404);
  } finally {
    server.close();
  }
});

test("fake pihole block and unblock", async () => {
  const p = new FakePiHole();
  await p.block("a");
  assert.deepEqual(p.blocked, ["a"]);
  await p.unblock("a");
  assert.deepEqual(p.blocked, []);
});

test("store reports summary", () => {
  const s = new Store(tmpDb());
  s.logEvent("tracker.example.com", "B", 3, "ember");
  s.logEvent("www.example.org", "A", 1, "ember");
  s.logSpend("chat", 0.0004);
  assert.deepEqual(s.summary(), { events: 2, blocked: 1, spend: 0.0004 });
  s.close();
});
