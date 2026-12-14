# Wrapped

A Spotify-Wrapped-style year in review of one person's Claude Code transcripts and GitHub pull
requests, rendered as one self-contained HTML page: story cards, then a timeline of the year.

## Generating someone's report

When the person asks for their Wrapped (or the report, the year in review), load the
`generate-wrapped` skill (`/generate-wrapped`) and follow it. It runs the whole pipeline,
including the summarising workflow, and ends with the page open in front of them. Don't
improvise the steps from the README.

## How it fits together

```
collect (deterministic)        aggregate (deterministic)       workflow (LLM)                 render
~/.claude/projects/**  ──►  data/cache/sessions.ndjson ─┐
gh GraphQL search      ──►  data/cache/github/*.json    ├─► data/stats.json ──► data/digests/ ──► data/llm/ ──► out/wrapped-<year>.html
Claude Code changelog  ──►  data/cache/claude-code-…    ┘   data/sessions.json  (weeks, standout     (per-week, per-session,
                                                                                 sessions, facts)       synthesis, checks)
```

- `src/collect/`: `transcripts.ts` walks every session and subagent transcript in a worker pool
  (`transcriptWorker.ts`) and caches one record per file, keyed on size + mtime, so re-runs only
  read what changed. `humanPrompts.ts` separates what the person typed from everything the
  harness injects in the user's place. `github.ts` fetches authored and reviewed PRs a month at a
  time (search caps at 1000 results per query).
- `src/aggregate/`: `index.ts` produces every counted number; `digests.ts` writes what the
  workflow reads; `final.ts` applies the workflow's fact-check verdicts to its synthesis.
  `pricing.ts` is the list-price table: add a row when a new model shows up as unpriced.
- `workflow/wrapped.workflow.js`: one agent per week and per standout session, a releases pass,
  an Opus synthesis, and four fact-checkers. Every agent writes its result under `data/llm/`, so
  the page re-renders without re-running it.
- `src/render/`: `index.ts` inlines the data, `style.css` and `client.js` into one HTML file.

Numbers on the page come only from `data/stats.json`; the workflow writes words, never counts.
Keep it that way: when a card needs a new number, count it in `aggregate/index.ts`.

## Working on the code

- Node 24 runs the TypeScript directly (type stripping): no build step. Imports carry `.ts`
  extensions, and only erasable syntax works (no enums, no parameter properties).
- `npm run typecheck` is the gate. There are no tests yet.
- `data/` and `out/` are gitignored and hold the person's transcripts in digested form: never
  commit them, and never paste their contents into issues or PRs.
- Check page changes in a real browser. Playwright refuses `file://` URLs, so serve `out/` with
  `python3 -m http.server --bind 127.0.0.1` and stop the server afterwards.
