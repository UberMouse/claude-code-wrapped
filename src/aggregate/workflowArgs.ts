// Prints the args for workflow/wrapped.workflow.js: run it from Claude Code with
//   Workflow({ scriptPath: "<repo>/workflow/wrapped.workflow.js", args: <this output> })
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../config.ts";

const config = loadConfig();
const weeks = (await readdir(join(config.dataDir, "digests", "weeks"))).map((f) => f.replace(/\.md$/, "")).sort();
const standouts: { sessionId: string }[] = JSON.parse(
  await readFile(join(config.dataDir, "digests", "standouts.json"), "utf8"),
);
const knownEvents = process.argv.find((a) => a.startsWith("--known-events="))?.slice("--known-events=".length);
console.log(
  JSON.stringify({
    dataDir: config.dataDir,
    year: config.year,
    weeks,
    standouts: standouts.map((s) => s.sessionId),
    ...(knownEvents ? { knownEvents } : {}),
  }),
);
