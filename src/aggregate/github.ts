import type { PullRequest, ReviewedPullRequest } from "../collect/github.ts";

const GENERATED =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|npm-shrinkwrap\.json|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|shard-timings\.json)$|\.snap$|(^|\/)(__generated__|generated)\//;
const PACKAGE_ROOTS = new Set(["packages", "apps", "libs", "services", "crates", "modules", "plugins"]);
const BOT = /\[bot\]$|^copilot/i;

export function isGenerated(path: string): boolean {
  return GENERATED.test(path);
}

/** Lines changed, leaving out lockfiles, snapshots and generated code where the file list shows them. */
export function handLines(pr: PullRequest): number {
  const generated = pr.files.filter((f) => isGenerated(f.path)).reduce((n, f) => n + f.additions + f.deletions, 0);
  return Math.max(0, pr.additions + pr.deletions - generated);
}

/**
 * The product area a file belongs to: `<repo>:packages/<category>/<name>` style for monorepos,
 * the top two folders otherwise. Claude Code config is its own area, since it tracks how the
 * workflow itself changed.
 */
export function areaOf(repo: string, path: string): string {
  const short = repo.split("/").pop() ?? repo;
  if (path.startsWith(".claude/") || /(^|\/)CLAUDE(\.local)?\.md$/.test(path) || path.startsWith(".github/instructions/")) {
    return "Claude Code setup";
  }
  const parts = path.split("/");
  if (parts.length === 1) return `${short}: (root)`;
  if (PACKAGE_ROOTS.has(parts[0])) {
    // packages/<category>/<name>/... or packages/<name>/src/...
    const third = parts[2];
    const nested = parts.length > 3 && third && !["src", "lib", "test", "tests", "dist", "config"].includes(third);
    return `${short}: ${parts.slice(0, nested ? 3 : 2).join("/")}`;
  }
  return `${short}: ${parts.slice(0, Math.min(2, parts.length - 1)).join("/")}`;
}

export interface StackRecord {
  repo: string;
  length: number;
  prs: { number: number; title: string }[];
}

/** Longest chain of PRs where each one's base branch is the head branch of the one below it. */
export function longestStacks(prs: PullRequest[], limit: number): StackRecord[] {
  const byHead = new Map<string, PullRequest>();
  for (const pr of prs) byHead.set(`${pr.repo}#${pr.headRef}`, pr);
  const parent = (pr: PullRequest): PullRequest | undefined =>
    pr.baseRef === pr.defaultBranch ? undefined : byHead.get(`${pr.repo}#${pr.baseRef}`);
  const depth = new Map<PullRequest, number>();
  const depthOf = (pr: PullRequest, seen = new Set<PullRequest>()): number => {
    const known = depth.get(pr);
    if (known !== undefined) return known;
    const p = parent(pr);
    const d = p && !seen.has(p) ? depthOf(p, seen.add(pr)) + 1 : 1;
    depth.set(pr, d);
    return d;
  };
  const tops = prs.filter((pr) => !prs.some((other) => other !== pr && parent(other) === pr));
  return tops
    .map((top) => {
      const chain: PullRequest[] = [];
      for (let cur: PullRequest | undefined = top; cur && !chain.includes(cur); cur = parent(cur)) chain.unshift(cur);
      return { repo: top.repo, length: depthOf(top), prs: chain.map((p) => ({ number: p.number, title: p.title })) };
    })
    .sort((a, b) => b.length - a.length)
    .slice(0, limit);
}

export function humanReviews(pr: PullRequest, me: string): PullRequest["reviews"] {
  return pr.reviews.filter((r) => r.author !== me && !BOT.test(r.author));
}

export function monthOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export interface PrSummary {
  repo: string;
  number: number;
  title: string;
  url: string;
  lines: number;
  createdAt: string;
  mergedAt: string | null;
}

export function summarise(pr: PullRequest): PrSummary {
  return {
    repo: pr.repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    lines: handLines(pr),
    createdAt: pr.createdAt,
    mergedAt: pr.mergedAt,
  };
}

export function githubStats(login: string, authored: PullRequest[], reviewed: ReviewedPullRequest[]) {
  const merged = authored.filter((p) => p.mergedAt);
  const byRepo: Record<string, { opened: number; merged: number; lines: number }> = {};
  const byMonth: Record<string, { opened: number; merged: number; lines: number }> = {};
  const areaByMonth: Record<string, Record<string, number>> = {};
  const areaTotals: Record<string, number> = {};
  for (const pr of authored) {
    const r = (byRepo[pr.repo] ??= { opened: 0, merged: 0, lines: 0 });
    r.opened += 1;
    const opened = (byMonth[monthOf(pr.createdAt)] ??= { opened: 0, merged: 0, lines: 0 });
    opened.opened += 1;
    if (!pr.mergedAt) continue;
    r.merged += 1;
    r.lines += handLines(pr);
    const m = (byMonth[monthOf(pr.mergedAt)] ??= { opened: 0, merged: 0, lines: 0 });
    m.merged += 1;
    m.lines += handLines(pr);
    const month = (areaByMonth[monthOf(pr.mergedAt)] ??= {});
    for (const f of pr.files) {
      if (isGenerated(f.path)) continue;
      const area = areaOf(pr.repo, f.path);
      month[area] = (month[area] ?? 0) + f.additions + f.deletions;
      areaTotals[area] = (areaTotals[area] ?? 0) + f.additions + f.deletions;
    }
  }

  const lived = (pr: PullRequest): number => {
    const start = Math.min(Date.parse(pr.createdAt), pr.firstCommitAt ? Date.parse(pr.firstCommitAt) : Infinity);
    return Date.parse(pr.mergedAt!) - start;
  };
  const top = <T>(xs: T[], score: (x: T) => number, n: number): T[] => [...xs].sort((a, b) => score(b) - score(a)).slice(0, n);

  return {
    login,
    totals: {
      opened: authored.length,
      merged: merged.length,
      linesMerged: merged.reduce((n, p) => n + handLines(p), 0),
      additions: merged.reduce((n, p) => n + p.additions, 0),
      deletions: merged.reduce((n, p) => n + p.deletions, 0),
      repos: Object.keys(byRepo).length,
      reviewedOthers: reviewed.length,
      reviewedAuthors: new Set(reviewed.map((r) => r.author)).size,
    },
    byRepo,
    byMonth,
    areaTotals: Object.fromEntries(Object.entries(areaTotals).sort((a, b) => b[1] - a[1]).slice(0, 40)),
    areaByMonth: Object.fromEntries(
      Object.entries(areaByMonth).map(([m, areas]) => [
        m,
        Object.fromEntries(Object.entries(areas).sort((a, b) => b[1] - a[1]).slice(0, 10)),
      ]),
    ),
    records: {
      biggest: top(merged, handLines, 5).map(summarise),
      mostReviewed: top(merged, (p) => humanReviews(p, login).length, 5).map((p) => ({
        ...summarise(p),
        reviews: humanReviews(p, login).length,
        reviewers: [...new Set(humanReviews(p, login).map((r) => r.author))],
      })),
      longestLived: top(merged, lived, 5).map((p) => ({ ...summarise(p), days: Math.round(lived(p) / 86_400_000) })),
      mostCommits: top(merged, (p) => p.commitCount, 5).map((p) => ({ ...summarise(p), commits: p.commitCount })),
      longestStacks: longestStacks(authored, 5),
      busiestMergeDay: (() => {
        const days: Record<string, number> = {};
        for (const p of merged) days[p.mergedAt!.slice(0, 10)] = (days[p.mergedAt!.slice(0, 10)] ?? 0) + 1;
        const [day, count] = Object.entries(days).sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
        return { day, count };
      })(),
    },
  };
}
