// Writes what the fan-out workflow reads:
//   data/digests/weeks/<YYYY-MM-DD>.md   one per week (Monday start): PRs, sessions, the person's prompts, Claude's wrap-ups
//   data/digests/sessions/<id>.md        the condensed conversation of each standout session
//   data/digests/standouts.json          which sessions were picked, and why
//   data/digests/facts.md                compact counted facts for the synthesis step
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PullRequest } from "../collect/github.ts";
import { loadConfig } from "../config.ts";
import { handLines } from "./github.ts";

const config = loadConfig();
const out = join(config.dataDir, "digests");
const WEEK_BUDGET_CHARS = 220_000;
const SESSION_BUDGET_CHARS = 350_000;
const STANDOUTS = Number(process.argv.find((a) => a.startsWith("--standouts="))?.split("=")[1] ?? 100);

interface TextLine {
  ts: string;
  who: "human" | "claude";
  source?: string;
  text: string;
}

function weekStart(ms: number): string {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function cleanBody(body: string, max: number): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<img[^>]*>/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, max);
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, " ").trim().slice(0, max);

async function readText(projectDir: string, sessionId: string): Promise<TextLine[]> {
  const file = join(config.dataDir, "text", projectDir, `${sessionId}.ndjson`);
  if (!existsSync(file)) return [];
  return (await readFile(file, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

async function main(): Promise<void> {
  const stats = JSON.parse(await readFile(join(config.dataDir, "stats.json"), "utf8"));
  const sessions: any[] = JSON.parse(await readFile(join(config.dataDir, "sessions.json"), "utf8"));
  let prs: PullRequest[] = [];
  try {
    prs = JSON.parse(await readFile(join(config.dataDir, "cache", "github.json"), "utf8")).authored;
  } catch {
    console.warn("no GitHub data; digests will have no PRs");
  }
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "weeks"), { recursive: true });
  await mkdir(join(out, "sessions"), { recursive: true });

  // ---- weekly digests --------------------------------------------------------------------------
  const weeks = new Map<string, { sessions: any[]; merged: PullRequest[]; opened: PullRequest[] }>();
  const week = (key: string) => {
    let w = weeks.get(key);
    if (!w) weeks.set(key, (w = { sessions: [], merged: [], opened: [] }));
    return w;
  };
  for (const s of sessions) if (s.first && s.activeMinutes > 0) week(weekStart(Date.parse(s.first))).sessions.push(s);
  for (const pr of prs) {
    if (pr.mergedAt) week(weekStart(Date.parse(pr.mergedAt))).merged.push(pr);
    else week(weekStart(Date.parse(pr.createdAt))).opened.push(pr);
  }

  const weekKeys = [...weeks.keys()].filter((k) => k.startsWith(String(config.year))).sort();
  for (const key of weekKeys) {
    const w = weeks.get(key)!;
    w.sessions.sort((a, b) => b.activeMinutes - a.activeMinutes);
    const cost = w.sessions.reduce((n, s) => n + s.cost, 0);
    const hours = w.sessions.reduce((n, s) => n + s.activeMinutes, 0) / 60;
    const head: string[] = [
      `# Week of ${key}`,
      "",
      `${w.sessions.length} sessions, ${hours.toFixed(0)} session-hours, $${cost.toFixed(0)} at API rates, ` +
        `${w.merged.length} PRs merged, ${w.opened.length} opened and not merged.`,
      "",
      "## PRs merged",
      ...w.merged
        .sort((a, b) => handLines(b) - handLines(a))
        .map((p) => `- ${p.repo}#${p.number} ${p.title} (${handLines(p)} lines)\n  ${oneLine(cleanBody(p.body, 600), 600)}`),
      "",
      "## PRs opened, not merged",
      ...w.opened.map((p) => `- ${p.repo}#${p.number} ${p.title} [${p.state.toLowerCase()}]`),
      "",
      "## Sessions (longest first)",
    ];
    // Share what's left of the budget across sessions, longer sessions first.
    const blocks: string[] = [];
    let used = head.join("\n").length;
    for (const s of w.sessions) {
      const text = s.hasText ? await readText(s.projectDir, s.sessionId) : [];
      const human = text.filter((t) => t.who === "human" && t.source !== "shell");
      const lastClaude = [...text].reverse().find((t) => t.who === "claude");
      const remaining = WEEK_BUDGET_CHARS - used;
      if (remaining < 2000) {
        blocks.push(`- ${s.title ?? oneLine(s.firstPrompt ?? "(no prompt)", 120)} — ${s.project}, ${s.activeMinutes} min`);
        continue;
      }
      const perPrompt = s.activeMinutes > 60 ? 400 : 250;
      const lines = [
        `### ${s.title ?? oneLine(s.firstPrompt ?? "(untitled)", 100)}`,
        `${s.project}${s.worktree ? ` · worktree ${s.worktree}` : ""} · ${s.activeMinutes} min · $${s.cost} · ` +
          `${s.prompts} prompts · ${s.subagents} subagents · ${s.interrupts} interrupts · ${s.corrections} corrections` +
          (s.skills.length ? ` · skills: ${s.skills.join(", ")}` : "") +
          (s.prLinks.length ? ` · PRs: ${s.prLinks.slice(0, 8).join(", ")}` : ""),
        ...human.slice(0, 60).map((t) => `> [${t.ts.slice(5, 16)}] ${oneLine(t.text, perPrompt)}`),
        ...(human.length > 60 ? [`> … ${human.length - 60} more prompts`] : []),
        ...(lastClaude ? [`Claude's last message: ${oneLine(lastClaude.text, 1200)}`] : []),
        "",
      ];
      let block = lines.join("\n");
      if (block.length > remaining) block = block.slice(0, remaining - 20) + "\n…(truncated)\n";
      blocks.push(block);
      used += block.length;
    }
    await writeFile(join(out, "weeks", `${key}.md`), [...head, ...blocks].join("\n"));
  }

  // ---- standout sessions -----------------------------------------------------------------------
  const by = (score: (s: any) => number): any[] =>
    sessions.filter((s) => s.hasText).sort((a, b) => score(b) - score(a));
  const prKey = (p: PullRequest): string => `${p.repo}#${p.number}`;
  const bigPrs = new Set(
    [...prs].filter((p) => p.mergedAt).sort((a, b) => handLines(b) - handLines(a)).slice(0, 60).map(prKey),
  );
  // The busiest session of each month comes first, so every part of the year is read in depth.
  const busiestOfMonth = new Map<string, any>();
  for (const s of by((s) => s.activeMinutes)) {
    const m = s.first?.slice(0, 7);
    if (m && !busiestOfMonth.has(m)) busiestOfMonth.set(m, s);
  }
  const categories: [string, any[]][] = [
    ["busiest of its month", [...busiestOfMonth.values()]],
    ["longest", by((s) => s.activeMinutes)],
    ["most tokens", by((s) => s.cost + s.subagentOutputTokens / 50_000)],
    ["most pushback", by((s) => s.corrections + s.interrupts * 2)],
    ["tied to a big PR", by((s) => s.activeMinutes).filter((s) => s.prLinks.some((l: string) => bigPrs.has(l)))],
    ["most subagents", by((s) => s.subagents)],
    ["most back-and-forth", by((s) => s.prompts)],
  ];
  // Round-robin: each category in turn adds its next session not yet picked, until there are enough.
  const picks = new Map<string, string[]>();
  const cursors = categories.map(() => 0);
  for (let progress = true; picks.size < STANDOUTS && progress; ) {
    progress = false;
    for (const [ci, [reason, list]] of categories.entries()) {
      while (cursors[ci] < list.length && picks.has(list[cursors[ci]].sessionId)) {
        picks.get(list[cursors[ci]].sessionId)!.push(reason);
        cursors[ci] += 1;
      }
      if (cursors[ci] >= list.length || picks.size >= STANDOUTS) continue;
      picks.set(list[cursors[ci]].sessionId, [reason]);
      cursors[ci] += 1;
      progress = true;
    }
  }

  const standouts = [];
  for (const [id, reasons] of picks) {
    const s = sessions.find((x) => x.sessionId === id);
    const text = await readText(s.projectDir, s.sessionId);
    let body = text
      .map((t) => `[${t.ts.slice(0, 16).replace("T", " ")}] ${t.who === "human" ? `HUMAN (${t.source})` : "CLAUDE"}: ${t.text}`)
      .join("\n\n");
    if (body.length > SESSION_BUDGET_CHARS) {
      const half = SESSION_BUDGET_CHARS / 2;
      body = `${body.slice(0, half)}\n\n…(${body.length - SESSION_BUDGET_CHARS} characters of the middle left out)…\n\n${body.slice(-half)}`;
    }
    const header = [
      `# ${s.title ?? oneLine(s.firstPrompt ?? "(untitled)", 100)}`,
      `Session ${s.sessionId} · ${s.project} · ${s.first?.slice(0, 10)} → ${s.last?.slice(0, 10)} · ${s.activeMinutes} active min · ` +
        `$${s.cost} · ${s.prompts} prompts · ${s.subagents} subagents · ${s.corrections} corrections · ${s.interrupts} interrupts`,
      `Picked because: ${reasons.join(", ")}`,
      s.prLinks.length ? `PRs: ${s.prLinks.join(", ")}` : "",
      "",
    ].join("\n");
    await writeFile(join(out, "sessions", `${id}.md`), header + body);
    standouts.push({ sessionId: id, reasons, title: s.title, project: s.project, first: s.first, chars: body.length });
  }
  await writeFile(join(out, "standouts.json"), JSON.stringify(standouts, null, 1));

  // ---- facts for the synthesis step --------------------------------------------------------------
  const versions = Object.entries(stats.claudeCode.versionsFirst as Record<string, string>)
    .filter(([, ts]) => ts.startsWith(String(config.year)))
    .sort((a, b) => a[1].localeCompare(b[1]));
  const firsts = (m: Record<string, { n: number; first: string }>) =>
    Object.entries(m)
      .filter(([, v]) => v.first?.startsWith(String(config.year)))
      .sort((a, b) => a[1].first.localeCompare(b[1].first))
      .map(([k, v]) => `- ${v.first.slice(0, 10)} ${k} (used ${v.n}×)`);
  const words = stats.words;
  const facts = [
    `# Counted facts for ${config.year}`,
    "",
    "## Headline",
    "```json",
    JSON.stringify({ headline: stats.headline, parallelism: stats.parallelism, githubTotals: stats.github?.totals }, null, 1),
    "```",
    "",
    "## The person's words",
    `- ${words.interrupts} interrupts (Esc while Claude was working); prompts by source: ${JSON.stringify(words.promptsBySource)}`,
    `- Inbox questions answered: ${words.inboxAnswered}, of which they took Claude's recommendation ${words.inboxTookRecommendation} times`,
    ...words.corrections.map(
      (c: any) => `- correction "${c.label}": ${c.count}× — e.g. ${c.examples.slice(0, 6).map((e: string) => JSON.stringify(oneLine(e, 120))).join("; ")}`,
    ),
    `- Most repeated phrases (counted once per prompt): ${words.phrases.slice(0, 50).map(([p, n]: [string, number]) => `${p} ${n}`).join(", ")}`,
    `- Prompts by hour of week (Sun..Sat × 0..23h, local time): ${JSON.stringify(words.hourOfWeek)}`,
    `- Top shell commands Claude ran: ${Object.entries(stats.tooling.bash).slice(0, 20).map(([k, n]) => `${k} ${n}`).join(", ")}`,
    `- Top tools: ${Object.entries(stats.tooling.tools).slice(0, 20).map(([k, n]) => `${k} ${n}`).join(", ")}`,
    "",
    "## GitHub records",
    "```json",
    JSON.stringify(stats.github?.records ?? null, null, 1),
    "```",
    "",
    "## Models: first and last use, messages, output tokens",
    ...Object.entries(stats.models as Record<string, any>)
      .sort((a, b) => a[1].first.localeCompare(b[1].first))
      .map(([m, v]) => `- ${m}: ${v.first.slice(0, 10)} → ${v.last.slice(0, 10)}, ${v.messages} messages, ${v.output} output tokens`),
    "",
    "## Claude Code versions, by first use",
    ...versions.map(([v, ts]) => `- ${ts.slice(0, 10)} ${v}`),
    "",
    "## Skills, by first use",
    ...firsts(stats.tooling.skills),
    "",
    "## Subagent types, by first use",
    ...firsts(stats.tooling.agents),
    "",
    "## Workflows, by first use",
    ...firsts(stats.tooling.workflows),
    "",
    "## Slash commands, by first use",
    ...firsts(stats.tooling.commands),
    "",
    "## MCP servers, by first use",
    ...Object.entries(stats.tooling.mcpFirst as Record<string, string>)
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([k, ts]) => `- ${ts.slice(0, 10)} ${k}`),
    "",
    "## Monthly totals",
    ...Object.entries(stats.tokens.byMonth as Record<string, any>)
      .sort()
      .map(([m, t]) => {
        const gh = stats.github?.byMonth?.[m];
        return `- ${m}: $${t.cost.toFixed(0)} at API rates, ${(t.output / 1e6).toFixed(1)}M output tokens, ${stats.words.promptsByMonth[m] ?? 0} prompts` +
          (gh ? `, ${gh.merged} PRs merged (${gh.lines} lines)` : "");
      }),
    "",
    "## Projects: active hours per month",
    ...Object.entries(stats.projects.activeByProjectMonth as Record<string, Record<string, number>>)
      .map(([p, months]) => [p, months, Object.values(months).reduce((a, b) => a + b, 0)] as const)
      .sort((a, b) => b[2] - a[2])
      .slice(0, 15)
      .map(([p, months, total]) =>
        `- ${p} (${(total / 3.6e6).toFixed(0)}h): ${Object.entries(months).sort().map(([m, ms]) => `${m} ${(ms / 3.6e6).toFixed(0)}h`).join(", ")}`,
      ),
    "",
    "## Top product areas per month (lines changed in merged PRs)",
    ...Object.entries((stats.github?.areaByMonth ?? {}) as Record<string, Record<string, number>>)
      .sort()
      .map(([m, areas]) => `- ${m}: ${Object.entries(areas).slice(0, 6).map(([a, n]) => `${a} ${n}`).join("; ")}`),
  ];
  await writeFile(join(out, "facts.md"), facts.join("\n"));

  // ---- Claude Code releases you ran, dated by first use, new features only ----------------------
  try {
    const changelog = await readFile(join(config.dataDir, "cache", "claude-code-changelog.md"), "utf8");
    const firstSeen = new Map(versions);
    const sections = changelog.split(/^## /m).slice(1);
    const releases: string[] = [`# Claude Code releases first used in ${config.year} (new features only)`, ""];
    for (const section of sections.reverse()) {
      const [version, ...body] = section.split("\n");
      const seen = firstSeen.get(version.trim());
      if (!seen) continue;
      const added = body
        .filter((l) => l.startsWith("- ") && !/^- (Fixed|Improved|Reduced|Updated)\b/.test(l))
        .slice(0, 12)
        .map((l) => `  ${oneLine(l, 220)}`);
      if (added.length > 0) releases.push(`## ${version.trim()} — first used ${seen.slice(0, 10)}`, ...added, "");
    }
    await writeFile(join(out, "claude-code-releases.md"), releases.join("\n"));
  } catch {
    console.warn("no Claude Code changelog; run collect:changelog");
  }
  console.log(`${weekKeys.length} weekly digests, ${standouts.length} standout sessions written to ${out}`);
}

await main();
