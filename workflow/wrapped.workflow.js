export const meta = {
  name: 'wrapped',
  description: 'Read a year of Claude Code and GitHub digests: weekly summaries, deep reads of standout sessions, then eras, timeline and personality',
  whenToUse: 'After `npm run digests`. Pass args {dataDir, year, weeks, standouts, knownEvents?}; `npm run --silent workflow-args` prints them.',
  phases: [
    { title: 'Read', detail: 'one agent per week digest and per standout session' },
    { title: 'Releases', detail: 'which Claude Code releases changed how the person worked' },
    { title: 'Synthesis', detail: 'eras, timeline, personality and card copy' },
    { title: 'Check', detail: 'fact-check timeline events against the digests' },
  ],
}

const { dataDir, year, weeks, standouts, knownEvents } = args
const d = (p) => `${dataDir}/${p}`

const PRIVACY = `The result is for the person themselves, and they may share a screenshot of a card with their team.
Never quote or repeat credentials, tokens, customer names or data, other people's private messages, or anything
that reads as a private complaint about a named colleague. Paraphrase instead.`

const EVENT = {
  type: 'object',
  properties: {
    date: { type: 'string', description: 'YYYY-MM-DD, as precise as the evidence allows' },
    title: { type: 'string', description: 'under 70 characters' },
    lane: { type: 'string', enum: ['product', 'workflow', 'model', 'claude-code', 'side-project', 'milestone'] },
    significance: { type: 'integer', minimum: 1, maximum: 5, description: '5 = one of the year\'s defining moments' },
    description: { type: 'string', description: 'one or two sentences' },
    evidence: { type: 'string', description: 'what in the source shows this: PR numbers, session titles, a quote' },
  },
  required: ['date', 'title', 'lane', 'significance', 'description', 'evidence'],
}
const QUOTE = {
  type: 'object',
  properties: {
    date: { type: 'string' },
    text: { type: 'string', description: 'the person\'s own words, verbatim, under 200 characters' },
    why: { type: 'string', description: 'why it is funny, telling or memorable' },
  },
  required: ['date', 'text', 'why'],
}

const WEEK_SCHEMA = {
  type: 'object',
  properties: {
    week: { type: 'string' },
    headline: { type: 'string', description: 'the week in under 12 words' },
    summary: { type: 'string', description: '2-4 sentences: what was built, shipped, fought with' },
    themes: { type: 'array', items: { type: 'string' }, description: 'short tags, e.g. "map viewer v11 port", "CI flakes", "workflow tooling"' },
    projects: {
      type: 'array',
      items: { type: 'object', properties: { name: { type: 'string' }, what: { type: 'string' } }, required: ['name', 'what'] },
    },
    events: { type: 'array', items: EVENT },
    quotes: { type: 'array', items: QUOTE },
    workflowChanges: { type: 'array', items: { type: 'string' }, description: 'new ways of working with Claude this week: a new skill, agent type, workflow, hook, habit' },
    mood: { type: 'string', description: 'one word or short phrase for the week\'s energy' },
  },
  required: ['week', 'headline', 'summary', 'themes', 'projects', 'events', 'quotes', 'workflowChanges', 'mood'],
}

const SESSION_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    headline: { type: 'string', description: 'the session as a story title, under 10 words' },
    story: { type: 'string', description: '3-5 sentences: the goal, what went wrong or right, how it ended' },
    outcome: { type: 'string', enum: ['shipped', 'partly shipped', 'abandoned', 'investigation', 'ongoing', 'unclear'] },
    moments: {
      type: 'array',
      items: { type: 'object', properties: { date: { type: 'string' }, what: { type: 'string' } }, required: ['date', 'what'] },
      description: 'the 2-5 turning points',
    },
    quotes: { type: 'array', items: QUOTE },
    events: { type: 'array', items: EVENT },
    funFact: { type: 'string', description: 'one surprising or funny fact about this session, or empty' },
  },
  required: ['sessionId', 'headline', 'story', 'outcome', 'moments', 'quotes', 'events', 'funFact'],
}

const RELEASES_SCHEMA = {
  type: 'object',
  properties: {
    releases: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          version: { type: 'string' },
          date: { type: 'string', description: 'first used, YYYY-MM-DD' },
          feature: { type: 'string', description: 'the feature, in plain words' },
          impact: { type: 'string', description: 'how it changed this person\'s work, with the evidence' },
          significance: { type: 'integer', minimum: 1, maximum: 5 },
        },
        required: ['version', 'date', 'feature', 'impact', 'significance'],
      },
    },
  },
  required: ['releases'],
}

const SYNTHESIS_SCHEMA = {
  type: 'object',
  properties: {
    eras: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'evocative, under 5 words' },
          start: { type: 'string' },
          end: { type: 'string' },
          summary: { type: 'string', description: '2-3 sentences' },
          focus: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'start', 'end', 'summary', 'focus'],
      },
      description: '4-8 eras covering the year without gaps',
    },
    timeline: { type: 'array', items: EVENT, description: '30-60 events across all lanes, deduplicated' },
    personality: {
      type: 'object',
      properties: {
        archetype: { type: 'string', description: 'a fun "The ___" developer archetype' },
        tagline: { type: 'string' },
        description: { type: 'string', description: '3-4 sentences, affectionate and specific, grounded in the numbers' },
        traits: {
          type: 'array',
          items: { type: 'object', properties: { trait: { type: 'string' }, evidence: { type: 'string' } }, required: ['trait', 'evidence'] },
        },
      },
      required: ['archetype', 'tagline', 'description', 'traits'],
    },
    cards: {
      type: 'array',
      description: 'copy for 12-18 story cards, in display order',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'kebab-case' },
          kind: { type: 'string', enum: ['headline-number', 'tokens', 'model-eras', 'claude-code-releases', 'tooling', 'parallelism', 'product-eras', 'records', 'words', 'personality', 'moment', 'closing'] },
          eyebrow: { type: 'string', description: 'small text above, under 6 words' },
          big: { type: 'string', description: 'the big number or phrase' },
          body: { type: 'string', description: '1-2 sentences' },
        },
        required: ['id', 'kind', 'eyebrow', 'big', 'body'],
      },
    },
    topQuotes: { type: 'array', items: QUOTE, description: 'the 8-12 best quotes of the year' },
    topMoments: {
      type: 'array',
      items: { type: 'object', properties: { date: { type: 'string' }, title: { type: 'string' }, story: { type: 'string' } }, required: ['date', 'title', 'story'] },
      description: '5-8 standout moments',
    },
  },
  required: ['eras', 'timeline', 'personality', 'cards', 'topQuotes', 'topMoments'],
}

const VERDICTS_SCHEMA = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          verdict: { type: 'string', enum: ['confirmed', 'redate', 'refuted', 'unverifiable'] },
          correctedDate: { type: 'string', description: 'for redate: the date the evidence supports' },
          note: { type: 'string' },
        },
        required: ['index', 'verdict', 'note'],
      },
    },
  },
  required: ['verdicts'],
}

const persist = (path) => `When you have the result, write it as JSON with the Write tool to ${path} (create folders as needed), then return it.`

// ---- Read: weeks and standout sessions run side by side --------------------------------------
phase('Read')
const [weekResults, sessionResults] = await Promise.all([
  pipeline(weeks, (week) =>
    agent(
      `You are summarising one week of a developer's year for a "Wrapped" year-in-review.
Read ${d(`digests/weeks/${week}.md`)} in full (use offset/limit if it is long). It lists the PRs merged and opened,
and every Claude Code session that week with the person's own prompts ("> " lines) and Claude's last message.
Work out what the week was about: products and features, the problems fought, and changes in how the person
worked with Claude (new skills, agent types, workflows, hooks, habits). Pick events that would belong on a
timeline of the year, at their real significance (most weeks have none above 3). Pick quotes that are the
person's own words and are funny, exasperated or telling.
${PRIVACY}
${persist(d(`llm/weeks/${week}.json`))}`,
      { label: `week ${week}`, phase: 'Read', schema: WEEK_SCHEMA, model: 'sonnet', effort: 'medium' },
    ),
  ),
  pipeline(standouts, (id) =>
    agent(
      `You are reading one standout Claude Code session for a developer's "Wrapped" year-in-review.
Read ${d(`digests/sessions/${id}.md`)} in full, in parts with offset/limit (it can be long). Its header says why it was
picked. "HUMAN" lines are the person; "CLAUDE" lines are Claude's text replies (tool calls are left out).
Tell its story: the goal, the turning points, how it ended. Pull out the person's most memorable lines verbatim.
${PRIVACY}
${persist(d(`llm/sessions/${id}.json`))}`,
      { label: `session ${id.slice(0, 8)}`, phase: 'Read', schema: SESSION_SCHEMA, model: 'sonnet', effort: 'medium' },
    ),
  ),
])
const weeksOk = weekResults.filter(Boolean)
const sessionsOk = sessionResults.filter(Boolean)
log(`read ${weeksOk.length}/${weeks.length} weeks and ${sessionsOk.length}/${standouts.length} sessions`)

// ---- Releases --------------------------------------------------------------------------------
phase('Releases')
const releases = await agent(
  `Find the Claude Code releases that changed how this developer worked in ${year}.
Read ${d('digests/claude-code-releases.md')} (new features of each version they ran, dated by first use; in parts if long)
and ${d('digests/facts.md')} (when each skill, subagent type, workflow, command and MCP server was first used, and
monthly activity). A release matters when its feature shows up in their usage soon after: e.g. the first
workflow run after workflows shipped, subagent counts jumping after background agents, worktrees after worktree support.
Here is what each week looked like, as JSON: ${JSON.stringify(weeksOk.map((w) => ({ week: w.week, headline: w.headline, workflowChanges: w.workflowChanges })))}
Return 8-15 releases, each with the evidence that it mattered to them.
${persist(d('llm/releases.json'))}`,
  { label: 'releases', phase: 'Releases', schema: RELEASES_SCHEMA, model: 'sonnet', effort: 'high' },
)

// ---- Synthesis -------------------------------------------------------------------------------
phase('Synthesis')
const synthesis = await agent(
  `You are writing a developer's ${year} "Wrapped": a Spotify-Wrapped-style year in review of their work with
Claude Code and GitHub. It opens with story cards, then a timeline with lanes: product, workflow, model,
claude-code, side-project, milestone.

Read ${d('digests/facts.md')} first: the counted numbers (tokens, cost at API rates, models and when they were
used, Claude Code versions, skills and agents by first use, the person's words, GitHub records, product areas
per month, projects per month). Numbers on cards must come from there, exactly.

Then these, as JSON:
WEEKS: ${JSON.stringify(weeksOk)}
STANDOUT SESSIONS: ${JSON.stringify(sessionsOk)}
RELEASES THAT MATTERED: ${JSON.stringify(releases?.releases ?? [])}
${knownEvents ? `EVENTS THE PERSON SAYS BELONG ON THE TIMELINE (include each, dated from the evidence): ${knownEvents}` : ''}

Write:
- eras: 4-8 named chapters of the year, contiguous, each with its focus.
- timeline: 30-60 events across all lanes, deduplicated across weeks, each dated as precisely as the evidence allows.
  Model events: when they switched their main model. Claude Code events: from the releases list.
  Workflow events: new skills, agent types, workflows, hooks, ways of working that stuck.
- personality: a playful archetype grounded in the numbers (interrupts, recommendations taken, parallelism, phrases).
- cards: 12-18 cards in display order, from a big opening number to a closing card.
- topQuotes and topMoments: the best of the year.
Tone: warm, dry, specific. No generic praise; every claim should point at something real.
${PRIVACY}
${persist(d('llm/synthesis.json'))}`,
  { label: 'synthesis', phase: 'Synthesis', schema: SYNTHESIS_SCHEMA, model: 'opus', effort: 'high' },
)
if (!synthesis) throw new Error('synthesis failed')

// ---- Check: each quarter's events against the weekly digests -----------------------------------
phase('Check')
const quarters = [
  ['01', '02', '03'],
  ['04', '05', '06'],
  ['07', '08', '09'],
  ['10', '11', '12'],
]
const indexed = synthesis.timeline.map((e, i) => ({ ...e, index: i }))
const checks = await parallel(
  quarters.map((months) => () => {
    const events = indexed.filter((e) => months.includes(e.date.slice(5, 7)))
    if (events.length === 0) return Promise.resolve({ verdicts: [] })
    return agent(
      `Fact-check these timeline events from a developer's ${year} year-in-review. For each, find the evidence in the
weekly digests (${d('digests/weeks/')}, one file per week named by its Monday; grep them) or in ${d('digests/facts.md')} and ${d('digests/claude-code-releases.md')}.
Each event's "index" field is its id: return it unchanged.
Verdict per event: confirmed (the evidence supports it and the date is within a week), redate (it happened, on a
different date: give correctedDate), refuted (the evidence contradicts it, or it is a misreading), unverifiable
(nothing found either way). Be skeptical: a plausible-sounding event with no evidence is unverifiable, not confirmed.
EVENTS: ${JSON.stringify(events)}
${persist(d(`llm/checks-Q${quarters.indexOf(months) + 1}.json`))}`,
      { label: `check Q${quarters.indexOf(months) + 1}`, phase: 'Check', schema: VERDICTS_SCHEMA, model: 'sonnet', effort: 'high' },
    )
  }),
)
const verdicts = checks.filter(Boolean).flatMap((c) => c.verdicts)
const count = (v) => verdicts.filter((x) => x.verdict === v).length
log(`timeline checks: ${count('confirmed')} confirmed, ${count('redate')} redated, ${count('refuted')} refuted, ${count('unverifiable')} unverifiable, ${synthesis.timeline.length - verdicts.length} unchecked`)
return {
  weeks: `${weeksOk.length}/${weeks.length}`,
  sessions: `${sessionsOk.length}/${standouts.length}`,
  releases: releases?.releases?.length ?? 0,
  eras: synthesis.eras.map((e) => `${e.start}..${e.end} ${e.name}`),
  timeline: synthesis.timeline.length,
  refuted: verdicts.filter((v) => v.verdict === 'refuted').map((v) => `${synthesis.timeline[v.index]?.date} ${synthesis.timeline[v.index]?.title}: ${v.note}`),
  archetype: synthesis.personality.archetype,
}
