#!/usr/bin/env node
import { parseArgs } from "node:util";
import { configFromEnv } from "./config.js";
import { runProbe } from "./probe.js";
import { Store } from "./store.js";
import { Watchdog } from "./watchdog.js";
import { feedLoop, runServer } from "./web.js";

const COMMANDS = ["serve", "watch", "probe", "status"] as const;
type Command = (typeof COMMANDS)[number];

const USAGE = `usage: piguard [--once] [--interval SECONDS] [${COMMANDS.join("|")}]

PiGuard privacy watchdog
  --once       single watchdog tick then exit
  --interval   watch loop interval in seconds (default 30)`;

async function main(argv = process.argv.slice(2)): Promise<number | void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      once: { type: "boolean", default: false },
      interval: { type: "string", default: "30" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0] as Command | undefined;
  if (values.help || positionals.length > 1 || (command && !COMMANDS.includes(command))) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }

  const cfg = configFromEnv();

  if (command === "probe") {
    const r = await runProbe(cfg);
    console.log(`probe ok=${r.ok} spent=$${r.spent} -> out/probe.json`);
    return r.ok ? 0 : 1;
  }

  if (values.once) {
    const results = await new Watchdog(cfg).tick();
    console.log(`PiGuard tick:`, results);
    return 0;
  }

  if (command === "serve") return runServer(cfg);

  if (command === "status") {
    console.log(new Store(cfg.dbPath).summary());
    return 0;
  }

  // default: watch loop
  console.log(`PiGuard watching model=${cfg.model} cap=$${cfg.budgetCap}`);
  await feedLoop(new Watchdog(cfg), Number(values.interval) * 1000);
}

main().then(
  (code) => {
    if (typeof code === "number") process.exitCode = code;
  },
  (e) => {
    console.error(e);
    process.exitCode = 1;
  },
);
