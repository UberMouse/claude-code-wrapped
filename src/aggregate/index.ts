// Turns the collected caches into data/stats.json (everything the page and the workflow count on)
// and data/sessions.json (one line per main session in the year, for digests and deep-read picks).
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { PullRequest, ReviewedPullRequest } from "../collect/github.ts";
import type { Counted, SessionRecord } from "../collect/transcriptRecord.ts";
import { loadConfig } from "../config.ts";
import { githubStats } from "./github.ts";
import { costOf } from "./pricing.ts";
import { CORRECTIONS, correctionsIn, phrasesIn, topPhrases } from "./text.ts";

const config = loadConfig();
const inYear = (ms: number): boolean => ms >= config.yearStart && ms < config.yearEnd;
const dayKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const monthKey = (ms: number): string => dayKey(ms).slice(0, 7);

// ---- project identity -------------------------------------------------------------------------

const projectCache = new Map<string, string>();
/** Worktrees and extra clones of one repository count as one project, named after its remote. */
function projectOf(cwd: string | undefined): string {
  if (!cwd) return "(unknown)";
  const root = cwd.replace(/\/\.claude\/worktrees\/.*$/, "").replace(/\/\.worktrees\/.*$/, "");
  const hit = projectCache.get(root);
  if (hit) return hit;
  let name = basename(root);
  if (existsSync(root)) {
    try {
      const url = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      const m = /[:/]([^/:]+\/[^/]+?)(\.git)?$/.exec(url);
      if (m) name = m[1];
    } catch {
      // Not a git checkout, or no origin.
    }
  }
  projectCache.set(root, name);
  return name;
}

// ---- accumulators -------------------------------------------------------------------------------

interface TokenTotals {
  messages: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}
const emptyTokens = (): TokenTotals => ({ messages: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

function mergeCounted(into: Record<string, Counted & { sessions?: number }>, from: Record<string, Counted>): void {
  for (const [k, v] of Object.entries(from)) {
    const e = into[k];
    if (!e) into[k] = { n: v.n, first: v.first, sessions: 1 };
    else {
      e.n += v.n;
      e.sessions = (e.sessions ?? 0) + 1;
      if (v.first && (!e.first || v.first < e.first)) e.first = v.first;
    }
  }
}

function add(map: Record<string, number>, key: string, n = 1): void {
  map[key] = (map[key] ?? 0) + n;
}

async function main(): Promise<void> {
  const seen = new Set<number>();
  const tokensByDay: Record<string, Record<string, TokenTotals>> = {};
  const tokensByKind: Record<string, TokenTotals> = {};
  const tokensByProjectMonth: Record<string, Record<string, TokenTotals>> = {};
  const unpricedModels = new Set<string>();
  // Output tokens per day per model in the person's own sessions: which model they were driving.
  const mainModelByDay: Record<string, Record<string, number>> = {};
  const modelSpan: Record<string, { first: string; last: string; messages: number; output: number }> = {};
  const versionsFirst: Record<string, string> = {};
  const versionSessionsByMonth: Record<string, Record<string, number>> = {};
  const tools: Record<string, number> = {};
  const bash: Record<string, number> = {};
  const skills: Record<string, Counted & { sessions?: number }> = {};
  const agents: Record<string, Counted & { sessions?: number }> = {};
  const workflows: Record<string, Counted & { sessions?: number }> = {};
  const commands: Record<string, Counted & { sessions?: number }> = {};
  const mcpFirst: Record<string, string> = {};
  const subagentsByType: Record<string, number> = {};
  const promptsBySource: Record<string, number> = {};
  const promptsByMonth: Record<string, number> = {};
  const correctionCounts: Record<string, number> = {};
  const correctionsByMonth: Record<string, number> = {};
  const correctionExamples: Record<string, string[]> = {};
  const phraseCounts = new Map<string, number>();
  const hourOfWeek: number[] = Array(7 * 24).fill(0);
  const mainIntervals: [number, number, string][] = [];
  const allAgentIntervals: [number, number][] = [];
  const activeByProjectMonth: Record<string, Record<string, number>> = {};
  const sessionsByProjectMonth: Record<string, Record<string, number>> = {};
  const worktreesByDay: Record<string, Set<string>> = {};
  let interrupts = 0;
  let inboxAnswered = 0;
  let inboxTookRecommendation = 0;
  let workflowRuns = 0;
  const sessionIndex: any[] = [];
  const subagentCountByParent = new Map<string, number>();
  const subagentTokensByParent = new Map<string, number>();
  let counts = { main: 0, subagent: 0, workflowAgent: 0 };

  const lines = createInterface({
    input: createReadStream(join(config.dataDir, "cache", "sessions.ndjson")),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line) continue;
    const rec: SessionRecord = JSON.parse(line);
    const active = rec.intervals.some(([a, b]) => inYear(a) || inYear(b));
    if (!active) continue;
    const project = projectOf(rec.cwd);

    // Tokens, deduplicated across files: a resumed session repeats its parent's messages.
    const kindTotals = (tokensByKind[rec.kind] ??= emptyTokens());
    let sessionCost = 0;
    let sessionOutput = 0;
    for (const [hash, ms, mi, input, output, cacheRead, cw5, cw1] of rec.messages) {
      if (!inYear(ms) || seen.has(hash)) continue;
      seen.add(hash);
      const model = rec.models[mi];
      const cost = costOf(model, input, output, cacheRead, cw5, cw1);
      if (cost === undefined) unpricedModels.add(model);
      for (const t of [
        ((tokensByDay[dayKey(ms)] ??= {})[model] ??= emptyTokens()),
        kindTotals,
        ((tokensByProjectMonth[project] ??= {})[monthKey(ms)] ??= emptyTokens()),
      ]) {
        t.messages += 1;
        t.input += input;
        t.output += output;
        t.cacheRead += cacheRead;
        t.cacheWrite += cw5 + cw1;
        t.cost += cost ?? 0;
      }
      sessionCost += cost ?? 0;
      sessionOutput += output;
      if (rec.kind === "main") add((mainModelByDay[dayKey(ms)] ??= {}), model, output);
      const span = (modelSpan[model] ??= { first: new Date(ms).toISOString(), last: new Date(ms).toISOString(), messages: 0, output: 0 });
      const iso = new Date(ms).toISOString();
      if (iso < span.first) span.first = iso;
      if (iso > span.last) span.last = iso;
      span.messages += 1;
      span.output += output;
    }

    for (const [v, ts] of Object.entries(rec.versions)) {
      if (!versionsFirst[v] || ts < versionsFirst[v]) versionsFirst[v] = ts;
    }
    for (const [k, n] of Object.entries(rec.tools)) {
      add(tools, k, n);
      if (k.startsWith("mcp:") && rec.first && (!mcpFirst[k] || rec.first < mcpFirst[k])) mcpFirst[k] = rec.first;
    }
    for (const [k, n] of Object.entries(rec.bash)) add(bash, k, n);
    mergeCounted(skills, rec.skills);
    mergeCounted(agents, rec.agents);
    mergeCounted(workflows, rec.workflows);
    workflowRuns += Object.values(rec.workflows).reduce((n, w) => n + w.n, 0);

    if (rec.kind !== "main") {
      if (rec.kind === "subagent") counts.subagent += 1;
      else counts.workflowAgent += 1;
      add(subagentsByType, rec.agentType ?? (rec.kind === "workflow-agent" ? "workflow agent" : "unknown"));
      allAgentIntervals.push(...rec.intervals);
      if (rec.parentSessionId) {
        subagentCountByParent.set(rec.parentSessionId, (subagentCountByParent.get(rec.parentSessionId) ?? 0) + 1);
        subagentTokensByParent.set(rec.parentSessionId, (subagentTokensByParent.get(rec.parentSessionId) ?? 0) + sessionOutput);
      }
      continue;
    }

    counts.main += 1;
    mergeCounted(commands, rec.commands);
    interrupts += rec.interrupts;
    inboxAnswered += rec.inboxAnswered;
    inboxTookRecommendation += rec.inboxTookRecommendation;
    const majorMinor = Object.keys(rec.versions).sort().pop()?.split(".").slice(0, 2).join(".");
    let activeMs = 0;
    for (const [a, b] of rec.intervals) {
      if (!inYear(a)) continue;
      mainIntervals.push([a, b, rec.sessionId]);
      allAgentIntervals.push([a, b]);
      activeMs += b - a;
      add((activeByProjectMonth[project] ??= {}), monthKey(a), b - a);
    }
    if (rec.first) {
      const start = Date.parse(rec.first);
      add((sessionsByProjectMonth[project] ??= {}), monthKey(start));
      if (majorMinor) add((versionSessionsByMonth[monthKey(start)] ??= {}), majorMinor);
      if (rec.worktreeName) (worktreesByDay[dayKey(start)] ??= new Set()).add(rec.worktreeName);
    }

    let sessionCorrections = 0;
    for (const p of rec.prompts) {
      const ms = Date.parse(p.ts);
      if (!inYear(ms)) continue;
      add(promptsBySource, p.source);
      if (p.source === "shell") continue;
      add(promptsByMonth, monthKey(ms));
      const d = new Date(ms);
      hourOfWeek[d.getDay() * 24 + d.getHours()] += 1;
      if (p.text.length > 1500) continue; // pastes, not the person's own phrasing
      const found = correctionsIn(p.text);
      if (found.length > 0) {
        sessionCorrections += 1;
        add(correctionsByMonth, monthKey(ms));
      }
      for (const key of found) {
        add(correctionCounts, key);
        const ex = (correctionExamples[key] ??= []);
        if (ex.length < 40 && p.text.length < 200) ex.push(p.text);
      }
      for (const phrase of phrasesIn(p.text)) phraseCounts.set(phrase, (phraseCounts.get(phrase) ?? 0) + 1);
    }

    sessionIndex.push({
      sessionId: rec.sessionId,
      project,
      projectDir: rec.projectDir,
      title: rec.title ?? null,
      worktree: rec.worktreeName ?? null,
      branches: rec.gitBranches.slice(0, 5),
      first: rec.first,
      last: rec.last,
      activeMinutes: Math.round(activeMs / 60_000),
      prompts: rec.prompts.length,
      firstPrompt: rec.prompts.find((p) => p.source !== "shell")?.text.slice(0, 300) ?? null,
      interrupts: rec.interrupts,
      corrections: sessionCorrections,
      cost: Math.round(sessionCost * 100) / 100,
      outputTokens: sessionOutput,
      tools: Object.values(rec.tools).reduce((a, b) => a + b, 0),
      skills: Object.keys(rec.skills),
      prLinks: rec.prLinks.map((l) => `${l.repo}#${l.number}`),
      hasText: rec.hasText,
      file: rec.file,
    });
  }
  for (const s of sessionIndex) {
    s.subagents = subagentCountByParent.get(s.sessionId) ?? 0;
    s.subagentOutputTokens = subagentTokensByParent.get(s.sessionId) ?? 0;
  }

  // ---- concurrency: most sessions (and agents) at work at the same moment ------------------------
  const peak = (intervals: [number, number][]): { max: number; at: string } => {
    const events: [number, number][] = [];
    for (const [a, b] of intervals) events.push([a, 1], [b + 60_000, -1]);
    events.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let cur = 0;
    let max = 0;
    let at = 0;
    for (const [t, d] of events) {
      cur += d;
      if (cur > max) {
        max = cur;
        at = t;
      }
    }
    return { max, at: at ? new Date(at).toISOString() : "" };
  };
  const unionMs = (intervals: [number, number][]): number => {
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [s, e] = [0, -1];
    for (const [a, b] of sorted) {
      if (a > e) {
        if (e >= s) total += e - s;
        [s, e] = [a, b];
      } else e = Math.max(e, b);
    }
    if (e >= s) total += e - s;
    return total;
  };
  const mainSpans = mainIntervals.map(([a, b]) => [a, b] as [number, number]);
  const sessionPeak = peak(mainSpans);
  const agentPeak = peak(allAgentIntervals);
  const activeDays = new Set(mainSpans.map(([a]) => dayKey(a)));
  const longest = [...sessionIndex].sort((a, b) => b.activeMinutes - a.activeMinutes)[0];
  const worktreePeak = Object.entries(worktreesByDay)
    .map(([day, set]) => ({ day, count: set.size }))
    .sort((a, b) => b.count - a.count)[0];

  // ---- tokens rolled up ------------------------------------------------------------------------
  const yearTotals = emptyTokens();
  const byModel: Record<string, TokenTotals> = {};
  const byMonth: Record<string, TokenTotals> = {};
  const byDay: Record<string, { cost: number; output: number }> = {};
  for (const [day, models] of Object.entries(tokensByDay)) {
    for (const [model, t] of Object.entries(models)) {
      for (const into of [yearTotals, (byModel[model] ??= emptyTokens()), (byMonth[day.slice(0, 7)] ??= emptyTokens())]) {
        into.messages += t.messages;
        into.input += t.input;
        into.output += t.output;
        into.cacheRead += t.cacheRead;
        into.cacheWrite += t.cacheWrite;
        into.cost += t.cost;
      }
      const d = (byDay[day] ??= { cost: 0, output: 0 });
      d.cost += t.cost;
      d.output += t.output;
    }
  }
  const priciestDay = Object.entries(byDay).sort((a, b) => b[1].cost - a[1].cost)[0];

  // ---- GitHub ----------------------------------------------------------------------------------
  let github: ReturnType<typeof githubStats> | null = null;
  try {
    const gh: { login: string; authored: PullRequest[]; reviewed: ReviewedPullRequest[] } = JSON.parse(
      await readFile(join(config.dataDir, "cache", "github.json"), "utf8"),
    );
    github = githubStats(gh.login, gh.authored, gh.reviewed);
  } catch (error) {
    console.warn(`no GitHub data (${String(error).split("\n")[0]}); run collect:github`);
  }

  const totalPrompts = Object.entries(promptsBySource).filter(([k]) => k !== "shell").reduce((n, [, v]) => n + v, 0);
  const stats = {
    year: config.year,
    generatedAt: new Date().toISOString(),
    headline: {
      sessions: counts.main,
      subagents: counts.subagent,
      workflowAgents: counts.workflowAgent,
      workflowRuns,
      activeDays: activeDays.size,
      claudeHours: Math.round(unionMs(mainSpans) / 3_600_000),
      sessionHours: Math.round(mainSpans.reduce((n, [a, b]) => n + b - a, 0) / 3_600_000),
      agentHours: Math.round(allAgentIntervals.reduce((n, [a, b]) => n + b - a, 0) / 3_600_000),
      prompts: totalPrompts,
      tokens: yearTotals,
      priciestDay: priciestDay ? { day: priciestDay[0], ...priciestDay[1] } : null,
      longestSession: longest
        ? { sessionId: longest.sessionId, title: longest.title, project: longest.project, minutes: longest.activeMinutes, first: longest.first }
        : null,
    },
    parallelism: { sessionPeak, agentPeak, worktreePeak, subagentsByType },
    tokens: { byModel, byMonth, byKind: tokensByKind, byDay, mainModelByDay, unpricedModels: [...unpricedModels] },
    models: modelSpan,
    claudeCode: { versionsFirst, versionSessionsByMonth },
    tooling: {
      tools: Object.fromEntries(Object.entries(tools).sort((a, b) => b[1] - a[1])),
      bash: Object.fromEntries(Object.entries(bash).sort((a, b) => b[1] - a[1]).slice(0, 40)),
      skills,
      agents,
      workflows,
      commands,
      mcpFirst,
    },
    projects: { tokensByProjectMonth, activeByProjectMonth, sessionsByProjectMonth },
    words: {
      promptsBySource,
      promptsByMonth,
      interrupts,
      inboxAnswered,
      inboxTookRecommendation,
      corrections: CORRECTIONS.map((c) => ({ key: c.key, label: c.label, count: correctionCounts[c.key] ?? 0, examples: correctionExamples[c.key] ?? [] })),
      correctionsByMonth,
      phrases: topPhrases(phraseCounts, 60),
      hourOfWeek,
    },
    github,
  };
  await writeFile(join(config.dataDir, "stats.json"), JSON.stringify(stats, null, 1));
  await writeFile(join(config.dataDir, "sessions.json"), JSON.stringify(sessionIndex));
  console.log(
    `${counts.main} sessions, ${counts.subagent} subagents, ${counts.workflowAgent} workflow agents; ` +
      `${yearTotals.messages} API messages, $${yearTotals.cost.toFixed(0)} at API rates` +
      (unpricedModels.size ? `; unpriced: ${[...unpricedModels].join(", ")}` : ""),
  );
}

await main();
