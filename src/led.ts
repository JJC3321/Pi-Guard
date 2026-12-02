import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CANDIDATES = ["/sys/class/leds/ACT", "/sys/class/leds/act", "/sys/class/leds/led0"];

export interface Led {
  blink(times?: number): Promise<void>;
}

/** Pi act LED via sysfs. On non-Pi (laptop) this is a no-op status holder. */
export class SysfsLed implements Led {
  readonly base: string | undefined;

  constructor(candidates = CANDIDATES) {
    this.base = candidates.find((p) => existsSync(join(p, "brightness")));
  }

  set(on: boolean): void {
    if (!this.base) return;
    try {
      writeFileSync(join(this.base, "brightness"), on ? "1" : "0");
    } catch {}
  }

  async blink(times = 1, ms = 150): Promise<void> {
    if (!this.base) return;
    for (let i = 0; i < times; i++) {
      this.set(true);
      await sleep(ms);
      this.set(false);
      await sleep(ms);
    }
  }
}
