import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Config {
  claudeDir: string;
  dataDir: string;
  year: number;
  /** Inclusive start, exclusive end, as epoch ms in local time. */
  yearStart: number;
  yearEnd: number;
}

function arg(name: string): string | undefined {
  const flag = `--${name}=`;
  return process.argv.find((a) => a.startsWith(flag))?.slice(flag.length);
}

export function loadConfig(): Config {
  const year = Number(arg("year") ?? process.env.WRAPPED_YEAR ?? new Date().getFullYear());
  return {
    claudeDir: resolve(arg("claude-dir") ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")),
    dataDir: resolve(arg("data-dir") ?? process.env.WRAPPED_DATA_DIR ?? "data"),
    year,
    yearStart: new Date(year, 0, 1).getTime(),
    yearEnd: new Date(year + 1, 0, 1).getTime(),
  };
}
