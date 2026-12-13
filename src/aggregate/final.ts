// Applies the workflow's fact-check verdicts to its synthesis: refuted events are dropped, redated
// ones moved, unverifiable ones kept with a flag. Writes data/llm/final.json for the renderer.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../config.ts";

interface Verdict {
  index: number;
  verdict: "confirmed" | "redate" | "refuted" | "unverifiable";
  correctedDate?: string;
  note: string;
}

const config = loadConfig();
const llm = join(config.dataDir, "llm");
const read = async (file: string): Promise<any> => JSON.parse(await readFile(join(llm, file), "utf8"));

const synthesis = await read("synthesis.json");
const releases = existsSync(join(llm, "releases.json")) ? (await read("releases.json")).releases : [];
const verdicts = new Map<number, Verdict>();
for (const q of [1, 2, 3, 4]) {
  if (!existsSync(join(llm, `checks-Q${q}.json`))) continue;
  for (const v of (await read(`checks-Q${q}.json`)).verdicts as Verdict[]) verdicts.set(v.index, v);
}

const timeline = [];
const dropped = [];
for (const [index, event] of (synthesis.timeline as any[]).entries()) {
  const v = verdicts.get(index);
  if (v?.verdict === "refuted") {
    dropped.push({ ...event, note: v.note });
    continue;
  }
  timeline.push({
    ...event,
    date: v?.verdict === "redate" && v.correctedDate ? v.correctedDate : event.date,
    check: v?.verdict ?? "unchecked",
  });
}
timeline.sort((a, b) => a.date.localeCompare(b.date));

await writeFile(join(llm, "final.json"), JSON.stringify({ ...synthesis, timeline, droppedEvents: dropped, releases }, null, 1));
console.log(`final: ${timeline.length} timeline events kept, ${dropped.length} refuted and dropped`);
