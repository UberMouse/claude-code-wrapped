---
name: generate-wrapped
description: Generate the person's Claude Code + GitHub "Wrapped" year in review end to end - collect transcripts and PRs, count, digest, run the summarising workflow (about 150 agents), fact-check, render the page and show it. Use when asked to generate, build, refresh or re-run the Wrapped, the report or the year in review.
---

# Generate the Wrapped

Invoking this skill is the person's opt-in to the summarising workflow in step 4: about 150
agents, mostly Sonnet, plus one Opus synthesis. Say so in one line before step 4 starts, with
the week and session counts from step 3.

## 1. Settle the inputs

- **Year**: the current calendar year unless the person names another. For another year,
  prefix every command below with `WRAPPED_YEAR=<y>` (flags don't pass through `npm run collect`,
  which chains three scripts).
- **Known events**: ask once whether there are events they want on the timeline (a product
  launch, a workflow change, when a model landed). Optional; pass them in step 4.
- **Transcripts**: `~/.claude/projects`, or `CLAUDE_CONFIG_DIR=<dir>` if their Claude Code
  config lives elsewhere.

## 2. Check prerequisites

```sh
node --version            # 24 or later
gh auth status            # logged in; the GitHub step uses their login
npm install
```

Stop and tell the person if Node is older than 24 or `gh` is not logged in. Those are theirs to fix.

## 3. Collect, count, digest

```sh
npm run collect           # transcripts, PRs, Claude Code changelog
npm run aggregate
npm run digests           # -- --standouts=100 sets how many sessions get a deep read
npm run render            # a first page from the counts alone
```

Collecting reads every transcript once (re-runs only read changed files) and pages through
GitHub search month by month; run it in the background and wait for it to exit.
Read the last line `aggregate` prints: sessions, agents, API messages, cost, and any
`unpriced:` models. Add a row to `src/aggregate/pricing.ts` for each unpriced model (prices
from the `claude-api` skill or the public pricing page) and re-run `npm run aggregate`.

## 4. Run the summarising workflow

```sh
npm run --silent workflow-args                                   # prints the args JSON
npm run --silent workflow-args -- --known-events="<their notes>" # with events from step 1
```

Run the Workflow tool with `scriptPath` set to the absolute path of
`workflow/wrapped.workflow.js` in this repo (the repo must be the session's working directory,
or the tool refuses the path) and `args` set to that JSON, passed as an object, not a string. It runs in the background; wait for its completion notification.

If agents failed or the run was cut short, resume it with the same args and
`resumeFromRunId`: finished agents replay from cache. When the person only wants the eras or
events changed, edit the known events and resume: the 148 read agents come from cache and only
the synthesis and checks run again.

## 5. Apply the checks and render

```sh
npm run final             # drops refuted events, redates moved ones
npm run render
```

`final` prints how many events were kept and dropped. If more than a few were refuted, read
`data/llm/checks-Q*.json` and say what was wrong before showing the page.

## 6. Look at it, then hand it over

Serve `out/` on localhost (`python3 -m http.server <port> --bind 127.0.0.1`, in the
background), open `wrapped-<year>.html` in a browser (the `playwright-cli` agent or skill
where available), and screenshot every card and the timeline. Look for clipped or overlapping
text, empty cards, and charts that did not draw, and fix them in `src/render/` before handing
over. Stop the server you started.

Then give the person:
- the path to `out/wrapped-<year>.html`,
- the headline numbers and the archetype,
- the fact-check tally from step 5,
- a note that the **Language** button on the cards masks swearing in quotes before they share
  a screenshot, and that costs are list API prices, not what was billed.
