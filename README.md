# Wrapped

A Spotify-Wrapped-style year in review of your work with Claude Code and GitHub: story cards up
front, then a timeline of the year (eras; product, workflow, model, Claude Code, side-project and
milestone events; weekly API-rate cost and PRs merged). Everything stays on your machine except
what Claude Code itself reads while summarising.

Needs Node 24+, the `gh` CLI logged in, and Claude Code (for the summarising step).

## Run it

```sh
npm install
npm run collect          # transcripts (~/.claude/projects), your PRs and reviews, Claude Code's changelog
npm run aggregate        # data/stats.json and data/sessions.json: every counted number
npm run digests          # data/digests/: one file per week, standout sessions, facts for the synthesis
npm run render           # out/wrapped-<year>.html from the counts alone
```

Or start Claude Code in this repo and run `/generate-wrapped`: it does all of this, including
the workflow below, and checks the page in a browser before handing it over.

By hand, from Claude Code, run the summarising workflow and render again:

```
npm run --silent workflow-args      # prints the args
# in Claude Code: run the Workflow tool with scriptPath workflow/wrapped.workflow.js and those args
npm run final                       # applies the fact-check verdicts to the synthesis
npm run render
```

The workflow sends one agent per week and one per standout session (about 150 in all), then
an Opus synthesis that names the eras, writes the timeline, the cards and a personality card,
and four fact-checkers that confirm, redate or drop each timeline event against the digests.
Each agent writes its result under `data/llm/`, so a re-render never needs the workflow again.

Options (environment variables, or flags after `npm run <script> --`): `WRAPPED_YEAR` /
`--year=2026`, `CLAUDE_CONFIG_DIR` / `--claude-dir=`, `WRAPPED_DATA_DIR` / `--data-dir=`. `npm run digests -- --standouts=100`
sets how many sessions get a deep read. `npm run --silent workflow-args -- --known-events="…"`
passes events you want on the timeline.

Re-runs are incremental: transcripts are re-read only when a file's size or mtime changes, and
GitHub months are re-fetched only while they are recent.

## What it counts

- **Tokens and cost**: every assistant message's usage, deduplicated across resumed sessions,
  priced at list API rates (`src/aggregate/pricing.ts`). Not what you were billed.
- **Hours**: spans of activity with gaps under five minutes; "Claude hours" is the union across
  sessions, "agent hours" the sum including subagents.
- **Your words**: only what you typed, at the terminal or as a Plannotator Inbox reply; tool
  results, reminders, skill bodies and plugin automation are filtered out (`src/collect/humanPrompts.ts`).
- **Product areas**: lines changed in merged PRs per folder (`packages/<category>/<name>` in
  monorepos), with lockfiles and snapshots left out.
