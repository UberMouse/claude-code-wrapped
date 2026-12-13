// Walks ~/.claude/projects and summarises every session and subagent transcript into
// data/cache/sessions.ndjson. Unchanged files (same size and mtime) reuse their cached record.
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { loadConfig } from "../config.ts";
import type { SessionRecord } from "./transcriptRecord.ts";
import type { WorkItem } from "./transcriptWorker.ts";

const config = loadConfig();
const projectsDir = join(config.claudeDir, "projects");
const cacheFile = join(config.dataDir, "cache", "sessions.ndjson");
const textDir = join(config.dataDir, "text");

async function walk(dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "tool-results") await walk(full, out);
    } else if (entry.name.endsWith(".jsonl")) out.push(full);
  }
}

async function describe(file: string): Promise<WorkItem | undefined> {
  const parts = relative(projectsDir, file).split(sep);
  const projectDir = parts[0];
  const { mtimeMs, size } = await stat(file);
  if (parts.length === 2) {
    const sessionId = basename(file, ".jsonl");
    return {
      file,
      mtimeMs,
      size,
      kind: "main",
      projectDir,
      sessionId,
      textOut: join(textDir, projectDir, `${sessionId}.ndjson`),
    };
  }
  const subagentsAt = parts.indexOf("subagents");
  if (subagentsAt !== 2) return undefined;
  const workflowId = parts[subagentsAt + 1] === "workflows" ? parts[subagentsAt + 2] : undefined;
  let agentType: string | undefined;
  try {
    const meta = JSON.parse(await readFile(file.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    agentType = meta.agentType;
  } catch {
    // Older subagent transcripts have no meta file.
  }
  return {
    file,
    mtimeMs,
    size,
    kind: workflowId ? "workflow-agent" : "subagent",
    projectDir,
    sessionId: basename(file, ".jsonl"),
    parentSessionId: parts[1],
    agentType,
    workflowId,
  };
}

async function loadCache(): Promise<Map<string, SessionRecord>> {
  const cache = new Map<string, SessionRecord>();
  try {
    const lines = createInterface({ input: createReadStream(cacheFile), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      const rec: SessionRecord = JSON.parse(line);
      cache.set(rec.file, rec);
    }
  } catch {
    // First run.
  }
  return cache;
}

async function main(): Promise<void> {
  const files: string[] = [];
  await walk(projectsDir, files);
  const items = (await Promise.all(files.map(describe))).filter((i): i is WorkItem => i !== undefined);
  const cache = await loadCache();
  const results: SessionRecord[] = [];
  const todo: WorkItem[] = [];
  for (const item of items) {
    const hit = cache.get(item.file);
    if (hit && hit.mtimeMs === item.mtimeMs && hit.size === item.size) results.push(hit);
    else todo.push(item);
  }
  // Biggest first, so one huge file doesn't start last and hold up the run.
  todo.sort((a, b) => b.size - a.size);
  console.log(`${items.length} transcripts: ${results.length} cached, ${todo.length} to read`);

  const failures: string[] = [];
  let done = 0;
  let next = 0;
  const started = Date.now();
  const poolSize = Math.max(1, Math.min(Math.ceil(availableParallelism() / 2), todo.length));
  await Promise.all(
    Array.from({ length: poolSize }, async () => {
      const worker = new Worker(new URL("./transcriptWorker.ts", import.meta.url));
      try {
        while (next < todo.length) {
          const item = todo[next++];
          const reply = await new Promise<any>((resolve) => {
            worker.once("message", resolve);
            worker.postMessage(item);
          });
          if (reply.ok) results.push(reply.record);
          else failures.push(`${reply.file}: ${reply.error}`);
          done += 1;
          if (done % 1000 === 0) {
            console.log(`  ${done}/${todo.length} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
          }
        }
      } finally {
        await worker.terminate();
      }
    }),
  );

  await mkdir(join(config.dataDir, "cache"), { recursive: true });
  const out = createWriteStream(cacheFile);
  for (const rec of results) out.write(JSON.stringify(rec) + "\n");
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  console.log(`wrote ${results.length} records to ${cacheFile} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  if (failures.length > 0) {
    console.error(`${failures.length} files failed:\n${failures.slice(0, 20).join("\n")}`);
    process.exitCode = 1;
  }
}

await main();
