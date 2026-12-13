// Fetches the year's pull requests you authored (with files, reviews and commits) and the ones you
// reviewed, through the `gh` CLI's GraphQL access. Search caps results at 1000 per query, so the
// year is fetched a month at a time, split further if a month still hits the cap.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "../config.ts";

const run = promisify(execFile);
const config = loadConfig();
const cacheDir = join(config.dataDir, "cache", "github");

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  author: string;
  state: string;
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRef: string;
  baseRef: string;
  defaultBranch: string;
  labels: string[];
  commitCount: number;
  firstCommitAt: string | null;
  reviews: { author: string; state: string; at: string }[];
  commentCount: number;
  files: { path: string; additions: number; deletions: number }[];
}

export interface ReviewedPullRequest {
  repo: string;
  number: number;
  title: string;
  author: string;
  createdAt: string;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  myReviews: { state: string; at: string }[];
}

const AUTHORED_FIELDS = `
  ... on PullRequest {
    number title body url state isDraft createdAt mergedAt closedAt additions deletions changedFiles
    headRefName baseRefName
    author { login }
    repository { nameWithOwner defaultBranchRef { name } }
    labels(first: 20) { nodes { name } }
    commits(first: 1) { totalCount nodes { commit { authoredDate } } }
    reviews(first: 50) { nodes { author { login } state submittedAt } }
    comments { totalCount }
    files(first: 100) { nodes { path additions deletions } }
  }`;

const REVIEWED_FIELDS = `
  ... on PullRequest {
    number title createdAt mergedAt additions deletions
    author { login }
    repository { nameWithOwner }
    reviews(first: 30, author: $login) { nodes { state submittedAt } }
  }`;

async function graphql(query: string, variables: Record<string, string | number>): Promise<any> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(variables)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await run("gh", args, { maxBuffer: 256 * 1024 * 1024 });
      return JSON.parse(stdout);
    } catch (error: any) {
      // Secondary rate limits and 502s on big pages are routine; back off and retry.
      if (attempt >= 5) throw error;
      await new Promise((r) => setTimeout(r, 2000 * attempt * attempt));
    }
  }
}

async function searchAll(q: string, fields: string, login: string, pageSize: number): Promise<any[]> {
  const usesLogin = fields.includes("$login");
  const query = `query($q: String!, $after: String${usesLogin ? ", $login: String!" : ""}) {
    search(query: $q, type: ISSUE, first: ${pageSize}, after: $after) {
      issueCount
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }`;
  const nodes: any[] = [];
  let after: string | undefined;
  for (;;) {
    const vars: Record<string, string> = usesLogin ? { q, login } : { q };
    if (after) vars.after = after;
    const res = await graphql(query, vars);
    const s = res.data.search;
    if (s.issueCount > 1000) throw new Error(`window too wide: ${s.issueCount}`);
    nodes.push(...s.nodes);
    if (!s.pageInfo.hasNextPage) return nodes;
    after = s.pageInfo.endCursor;
  }
}

/** Searches [from, to) day by day ranges, halving any window the search API would truncate. */
async function searchRange(
  base: string,
  from: Date,
  to: Date,
  fields: string,
  login: string,
  pageSize: number,
): Promise<any[]> {
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  const last = new Date(to.getTime() - 86_400_000);
  try {
    return await searchAll(`${base} created:${day(from)}..${day(last)}`, fields, login, pageSize);
  } catch (error) {
    if (!String(error).includes("window too wide")) throw error;
    const mid = new Date(from.getTime() + Math.floor((to.getTime() - from.getTime()) / 86_400_000 / 2) * 86_400_000);
    if (mid.getTime() <= from.getTime()) throw error;
    return [
      ...(await searchRange(base, from, mid, fields, login, pageSize)),
      ...(await searchRange(base, mid, to, fields, login, pageSize)),
    ];
  }
}

function toAuthored(n: any): PullRequest {
  return {
    repo: n.repository.nameWithOwner,
    number: n.number,
    title: n.title,
    body: (n.body ?? "").slice(0, 4000),
    url: n.url,
    author: n.author?.login ?? "ghost",
    state: n.state,
    isDraft: n.isDraft,
    createdAt: n.createdAt,
    mergedAt: n.mergedAt,
    closedAt: n.closedAt,
    additions: n.additions,
    deletions: n.deletions,
    changedFiles: n.changedFiles,
    headRef: n.headRefName,
    baseRef: n.baseRefName,
    defaultBranch: n.repository.defaultBranchRef?.name ?? "main",
    labels: n.labels.nodes.map((l: any) => l.name),
    commitCount: n.commits.totalCount,
    firstCommitAt: n.commits.nodes[0]?.commit.authoredDate ?? null,
    reviews: n.reviews.nodes.map((r: any) => ({ author: r.author?.login ?? "ghost", state: r.state, at: r.submittedAt })),
    commentCount: n.comments.totalCount,
    files: n.files?.nodes ?? [],
  };
}

function toReviewed(n: any): ReviewedPullRequest {
  return {
    repo: n.repository.nameWithOwner,
    number: n.number,
    title: n.title,
    author: n.author?.login ?? "ghost",
    createdAt: n.createdAt,
    mergedAt: n.mergedAt,
    additions: n.additions,
    deletions: n.deletions,
    myReviews: n.reviews.nodes.map((r: any) => ({ state: r.state, at: r.submittedAt })),
  };
}

async function cached<T>(file: string, refresh: boolean, fetch: () => Promise<T>): Promise<T> {
  if (!refresh) {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch {
      // Not cached yet.
    }
  }
  const value = await fetch();
  await writeFile(file, JSON.stringify(value));
  return value;
}

async function main(): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  const { stdout } = await run("gh", ["api", "user", "-q", ".login"]);
  const login = stdout.trim();
  const now = new Date();
  const authored: PullRequest[] = [];
  const reviewed: ReviewedPullRequest[] = [];

  for (let month = 0; month < 12; month++) {
    const from = new Date(Date.UTC(config.year, month, 1));
    const to = new Date(Date.UTC(config.year, month + 1, 1));
    if (from > now) break;
    // Months still open can gain PRs and merges, so they are fetched fresh every run.
    const refresh = to.getTime() > now.getTime() - 14 * 86_400_000;
    const tag = `${config.year}-${String(month + 1).padStart(2, "0")}`;
    const a = await cached(join(cacheDir, `authored-${tag}.json`), refresh, async () =>
      (await searchRange(`is:pr author:${login}`, from, to, AUTHORED_FIELDS, login, 25)).map(toAuthored),
    );
    const r = await cached(join(cacheDir, `reviewed-${tag}.json`), refresh, async () =>
      (await searchRange(`is:pr reviewed-by:${login} -author:${login}`, from, to, REVIEWED_FIELDS, login, 50)).map(
        toReviewed,
      ),
    );
    authored.push(...a);
    reviewed.push(...r);
    console.log(`${tag}: ${a.length} authored, ${r.length} reviewed${refresh ? " (refreshed)" : ""}`);
  }

  await writeFile(join(config.dataDir, "cache", "github.json"), JSON.stringify({ login, authored, reviewed }));
  console.log(`total: ${authored.length} authored, ${reviewed.length} reviewed`);
}

await main();
