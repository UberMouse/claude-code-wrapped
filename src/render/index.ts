// Builds out/wrapped-<year>.html: one self-contained page (data, CSS and script inlined) from
// data/stats.json, data/sessions.json, the GitHub cache and, when the workflow has run, data/llm/.
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PullRequest } from "../collect/github.ts";
import { loadConfig } from "../config.ts";

const config = loadConfig();
const here = new URL(".", import.meta.url).pathname;
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, "utf8"));
const maybeJson = async (path: string): Promise<any> => (existsSync(path) ? readJson(path) : null);

function weekStart(ms: number): string {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const stats = await readJson(join(config.dataDir, "stats.json"));
const sessions: any[] = await readJson(join(config.dataDir, "sessions.json"));
const github = await maybeJson(join(config.dataDir, "cache", "github.json"));
const final = await maybeJson(join(config.dataDir, "llm", "final.json"));

// Weekly series for the timeline backdrop.
interface Week {
  start: string;
  cost: number;
  output: number;
  merged: number;
  sessions: number;
  mainModel?: string;
  llm?: any;
}
const weeks = new Map<string, Week>();
const modelOutput = new Map<string, Record<string, number>>();
const week = (key: string): Week => {
  let w = weeks.get(key);
  if (!w) weeks.set(key, (w = { start: key, cost: 0, output: 0, merged: 0, sessions: 0 }));
  return w;
};
for (let t = config.yearStart; t < Math.min(config.yearEnd, Date.now()); t += 7 * 86_400_000) week(weekStart(t));
for (const [day, d] of Object.entries(stats.tokens.byDay as Record<string, { cost: number; output: number }>)) {
  const w = week(weekStart(Date.parse(`${day}T12:00:00`)));
  w.cost += d.cost;
  w.output += d.output;
}
for (const [day, models] of Object.entries((stats.tokens.mainModelByDay ?? {}) as Record<string, Record<string, number>>)) {
  const key = weekStart(Date.parse(`${day}T12:00:00`));
  const acc = modelOutput.get(key) ?? {};
  for (const [m, n] of Object.entries(models)) acc[m] = (acc[m] ?? 0) + n;
  modelOutput.set(key, acc);
}
for (const [key, acc] of modelOutput) {
  week(key).mainModel = Object.entries(acc).sort((a, b) => b[1] - a[1])[0]?.[0]?.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}
for (const pr of (github?.authored ?? []) as PullRequest[]) {
  if (pr.mergedAt && Date.parse(pr.mergedAt) >= config.yearStart) week(weekStart(Date.parse(pr.mergedAt))).merged += 1;
}
for (const s of sessions) if (s.first) week(weekStart(Date.parse(s.first))).sessions += 1;
const llmWeeksDir = join(config.dataDir, "llm", "weeks");
if (existsSync(llmWeeksDir)) {
  for (const f of await readdir(llmWeeksDir)) {
    const w = weeks.get(f.replace(/\.json$/, ""));
    if (w) {
      const { headline, summary, themes, mood, quotes, workflowChanges } = await readJson(join(llmWeeksDir, f));
      w.llm = { headline, summary, themes, mood, quotes, workflowChanges };
    }
  }
}

const data = {
  year: config.year,
  stats: {
    headline: stats.headline,
    parallelism: stats.parallelism,
    tokens: { byMonth: stats.tokens.byMonth },
    models: stats.models,
    tooling: { skills: stats.tooling.skills },
    github: stats.github && {
      totals: stats.github.totals,
      areaByMonth: stats.github.areaByMonth,
      records: stats.github.records,
    },
    words: {
      phrases: stats.words.phrases,
      interrupts: stats.words.interrupts,
      inboxAnswered: stats.words.inboxAnswered,
      inboxTookRecommendation: stats.words.inboxTookRecommendation,
      promptsBySource: stats.words.promptsBySource,
    },
  },
  final,
  weeks: [...weeks.values()].filter((w) => w.start >= `${config.year}`).sort((a, b) => a.start.localeCompare(b.start)),
};

const css = await readFile(join(here, "style.css"), "utf8");
const js = await readFile(join(here, "client.js"), "utf8");
// Keep a stray "</script>" in a quote from closing the data block early.
const json = JSON.stringify(data).replace(/</g, "\\u003c");
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${config.year} Wrapped</title>
<style>${css}</style>
</head>
<body>
<main>
  <div class="deck" id="deck"></div>
  <section class="year">
    <h2>The year</h2>
    <div class="sub">Eras, events by lane, and what each week cost and shipped. Hover for detail, click a week or an event to pin it below.</div>
    <div class="legend" id="legend"></div>
    <div class="filters" id="filters"></div>
    <div class="timeline" id="timeline"></div>
    <div class="detail" id="detail"></div>
    <details class="table-toggle"><summary>All events as a table</summary>
      <table class="events" id="event-table"><thead><tr><th>Date</th><th>Lane</th><th>Event</th><th>What happened</th><th>Fact-check</th></tr></thead><tbody></tbody></table>
    </details>
    <h2 style="margin-top:3rem">Moments and words</h2>
    <div class="detail" id="moments"></div>
  </section>
</main>
<footer>Generated ${new Date().toISOString().slice(0, 10)} from Claude Code transcripts and GitHub. Costs are list API prices for the tokens used, not what was billed.</footer>
<div class="tooltip" id="tooltip" role="tooltip"></div>
<script>const DATA = ${json};</script>
<script>${js}</script>
</body>
</html>
`;
const outDir = join(config.dataDir, "..", "out");
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, `wrapped-${config.year}.html`);
await writeFile(outFile, html);
console.log(`wrote ${outFile} (${(html.length / 1024).toFixed(0)} KB)${final ? "" : " — no workflow output yet, so default cards and no timeline events"}`);
