// Saves Claude Code's public changelog. It has no dates; the digests date each version by when
// your own transcripts first show it.
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "../config.ts";

const config = loadConfig();
const { stdout } = await promisify(execFile)(
  "gh",
  ["api", "repos/anthropics/claude-code/contents/CHANGELOG.md", "-H", "Accept: application/vnd.github.raw"],
  { maxBuffer: 64 * 1024 * 1024 },
);
await mkdir(join(config.dataDir, "cache"), { recursive: true });
await writeFile(join(config.dataDir, "cache", "claude-code-changelog.md"), stdout);
console.log(`saved ${stdout.length} bytes of changelog`);
