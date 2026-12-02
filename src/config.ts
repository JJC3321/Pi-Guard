import { existsSync } from "node:fs";

export interface Config {
  modelApiKey: string;
  apiBase: string;
  model: string;
  budgetCap: number;
  piholeUrl: string;
  piholePassword: string;
  quietHours: string;
  dbPath: string;
}

export const DEFAULTS: Config = {
  modelApiKey: "",
  apiBase: "https://api.meta.ai/v1",
  model: "muse-ember-1.0",
  budgetCap: 9.0,
  piholeUrl: "http://127.0.0.1:8081",
  piholePassword: "",
  quietHours: "0-6",
  dbPath: "data/piguard.db",
};

export function makeConfig(overrides: Partial<Config> = {}): Config {
  return { ...DEFAULTS, ...overrides };
}

export function configFromEnv(envFile = ".env"): Config {
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = process.env;
  return makeConfig({
    modelApiKey: env.MODEL_API_KEY ?? DEFAULTS.modelApiKey,
    apiBase: env.MODEL_API_BASE ?? DEFAULTS.apiBase,
    model: env.MODEL_NAME ?? DEFAULTS.model,
    budgetCap: Number(env.PIGUARD_BUDGET_CAP ?? DEFAULTS.budgetCap),
    piholeUrl: env.PIHOLE_URL ?? DEFAULTS.piholeUrl,
    piholePassword: env.PIHOLE_PASSWORD ?? DEFAULTS.piholePassword,
    quietHours: env.PIGUARD_QUIET_HOURS ?? DEFAULTS.quietHours,
    dbPath: env.PIGUARD_DB ?? DEFAULTS.dbPath,
  });
}

export function inQuietHours(spec: string, hour: number): boolean {
  spec = spec.trim();
  if (!spec || spec === "none") return false;
  return spec.split(",").some((part) => {
    const [a, b] = part.trim().split("-").map(Number);
    if (b === undefined) return a === hour;
    return a <= b ? a <= hour && hour < b : hour >= a || hour < b;
  });
}
