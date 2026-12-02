import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { Config } from "./config.js";
import { errorMessage, Watchdog } from "./watchdog.js";

const INDEX = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");

export function createApp(cfg: Config, watchdog = new Watchdog(cfg)): Server {
  const { store } = watchdog.stack;

  return createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const send = (status: number, type: string, body: string) =>
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);

    if (req.method !== "GET") return send(404, "text/plain", "Not Found");
    if (path === "/") return send(200, "text/html; charset=utf-8", INDEX);
    if (path === "/api/status") {
      return send(200, "application/json", JSON.stringify({
        model: cfg.model, cap: cfg.budgetCap, pihole_url: cfg.piholeUrl,
        ...store.summary(), recent: store.recent(30), feed_error: watchdog.lastError,
      }));
    }
    send(404, "text/plain", "Not Found");
  });
}

/** Poll Pi-hole (+ Ember) in the background so /api/status streams. */
export async function feedLoop(w: Watchdog, intervalMs: number): Promise<never> {
  let lastLogged: string | null = null;
  for (;;) {
    try {
      await w.tick();
      if (lastLogged) console.log("feed recovered");
      lastLogged = null;
    } catch (e) {
      const msg = errorMessage(e);
      if (msg !== lastLogged) console.error(`feed tick failed: ${msg}`);
      lastLogged = msg;
    }
    await sleep(intervalMs);
  }
}

export function runServer(cfg: Config, host = "0.0.0.0", port = Number(process.env.PORT ?? 8000)): void {
  const envInterval = process.env.PIGUARD_TICK_INTERVAL;
  const intervalMs = 1000 * (envInterval ? Number(envInterval) : 5);
  const watchdog = new Watchdog(cfg);
  createApp(cfg, watchdog).listen(port, host, () => {
    console.log(`PiGuard dashboard on http://localhost:${port} (model ${cfg.model}, cap $${cfg.budgetCap})`);
    void feedLoop(watchdog, intervalMs);
  });
}
