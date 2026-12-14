/* global DATA */
const $ = (sel, root = document) => root.querySelector(sel)
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v
    else if (k === 'html') n.innerHTML = v
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else n.setAttribute(k, v)
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) n.append(kid)
  return n
}
const SVG = 'http://www.w3.org/2000/svg'
const svg = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
  for (const kid of kids.flat()) if (kid) n.append(kid)
  return n
}
const fmt = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : Math.round(n).toLocaleString())
const money = (n) => `$${Math.round(n).toLocaleString()}`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const S = DATA.stats
const F = DATA.final
const LANES = [
  { key: 'product', label: 'Product', color: 'var(--series-1)' },
  { key: 'workflow', label: 'Workflow', color: 'var(--series-2)' },
  { key: 'model', label: 'Models', color: 'var(--series-3)' },
  { key: 'claude-code', label: 'Claude Code', color: 'var(--series-4)' },
  { key: 'side-project', label: 'Side projects', color: 'var(--series-5)' },
  { key: 'milestone', label: 'Milestones', color: 'var(--series-7)' },
]

// ---- card visuals, keyed by card kind -----------------------------------------------------------
function barsSvg(values, labels, format) {
  const w = 720, h = 180, pad = 24, max = Math.max(...values, 1)
  const bw = (w - pad * 2) / values.length
  return svg('svg', { viewBox: `0 0 ${w} ${h + 30}`, role: 'img' },
    values.map((v, i) => {
      const bh = (v / max) * h
      const g = svg('g', {},
        svg('rect', { x: pad + i * bw + 3, y: h - bh, width: bw - 6, height: Math.max(bh, 1), rx: 4, fill: 'rgba(255,255,255,0.85)' }),
        svg('text', { x: pad + i * bw + bw / 2, y: h + 18, 'text-anchor': 'middle' }, document.createTextNode(labels[i])),
      )
      const t = svg('title'); t.textContent = `${labels[i]}: ${format(v)}`; g.append(t)
      return g
    }))
}

function modelGantt() {
  const total = Object.values(S.models).reduce((n, m) => n + m.messages, 0)
  const models = Object.entries(S.models).filter(([, m]) => m.messages > total * 0.01).sort((a, b) => a[1].first.localeCompare(b[1].first))
  const w = 760, rowH = 26, left = 170, y0 = Date.parse(`${DATA.year}-01-01`), y1 = Date.parse(`${DATA.year + 1}-01-01`)
  const x = (iso) => left + ((Date.parse(iso) - y0) / (y1 - y0)) * (w - left - 10)
  return svg('svg', { viewBox: `0 0 ${w} ${models.length * rowH + 24}` },
    MONTHS.map((m, i) => svg('text', { x: left + (i / 12) * (w - left - 10), y: models.length * rowH + 18 }, document.createTextNode(m))),
    models.map(([name, m], i) => {
      const g = svg('g', {},
        svg('text', { x: 0, y: i * rowH + 16 }, document.createTextNode(name.replace(/^claude-/, '').replace(/-\d{8}$/, ''))),
        svg('rect', { x: x(m.first), y: i * rowH + 5, width: Math.max(4, x(m.last) - x(m.first)), height: 14, rx: 4, fill: 'rgba(255,255,255,0.85)' }),
      )
      const t = svg('title'); t.textContent = `${name}: ${m.first.slice(0, 10)} → ${m.last.slice(0, 10)}, ${m.messages.toLocaleString()} messages`; g.append(t)
      return g
    }))
}

const list = (rows) => el('div', { class: 'list' }, rows.map(([k, v]) => el('div', { class: 'row' }, el('span', { class: 'k' }, k), el('span', { class: 'v' }, v))))
const stats = (items) => el('div', { class: 'stats' }, items.map(([n, l]) => el('div', {}, el('div', { class: 'n' }, n), el('div', { class: 'l' }, l))))

function visualFor(kind) {
  const months = Object.keys(S.tokens.byMonth).sort()
  switch (kind) {
    case 'tokens':
      return barsSvg(months.map((m) => S.tokens.byMonth[m].cost), months.map((m) => MONTHS[+m.slice(5) - 1]), money)
    case 'model-eras':
      return modelGantt()
    case 'parallelism':
      return stats([
        [S.parallelism.sessionPeak.max, 'sessions at once'],
        [S.parallelism.agentPeak.max, 'agents at once'],
        [S.parallelism.worktreePeak?.count ?? '–', 'worktrees in one day'],
        [fmt(S.headline.subagents + S.headline.workflowAgents), 'agents sent out'],
      ])
    case 'tooling': {
      const top = Object.entries(S.tooling.skills).sort((a, b) => b[1].n - a[1].n).slice(0, 8)
      return list(top.map(([k, v]) => [`${v.n}×`, `${k} — since ${v.first.slice(0, 10)}`]))
    }
    case 'product-eras': {
      const rows = Object.entries(S.github?.areaByMonth ?? {}).sort().map(([m, areas]) => {
        const top = Object.keys(areas).filter((a) => !a.endsWith('docs/plans') && !a.includes('.issues')).slice(0, 2)
        return [MONTHS[+m.slice(5) - 1], top.map((a) => a.replace(/^[^:]+: /, '').replace(/^packages\//, '')).join(' · ')]
      })
      return list(rows)
    }
    case 'records': {
      const r = S.github?.records
      if (!r) return null
      const stack = r.longestStacks[0]
      return list([
        [`${fmt(r.biggest[0].lines)}`, `lines — biggest PR: ${r.biggest[0].title}`],
        [`${stack?.length ?? 0} PRs`, 'in your tallest stack'],
        [`${r.busiestMergeDay.count}`, `PRs merged on ${r.busiestMergeDay.day}`],
        [`${Math.round((S.headline.longestSession?.minutes ?? 0) / 60)}h`, `longest session: ${S.headline.longestSession?.title ?? ''}`],
      ])
    }
    case 'words': {
      const w = S.words
      const rate = w.inboxAnswered ? Math.round((w.inboxTookRecommendation / w.inboxAnswered) * 100) : null
      return list([
        ...w.phrases.slice(0, 6).map(([p, n]) => [`${n}×`, `“${p}”`]),
        [`${w.interrupts}`, 'times you hit Esc mid-thought'],
        ...(rate !== null ? [[`${rate}%`, 'of the time you took Claude’s recommendation']] : []),
      ])
    }
    case 'claude-code-releases':
      return list((F?.releases ?? []).sort((a, b) => b.significance - a.significance).slice(0, 6).sort((a, b) => a.date.localeCompare(b.date)).map((r) => [r.date.slice(5), `${r.version} — ${r.feature}`]))
    case 'personality':
      return list((F?.personality?.traits ?? []).slice(0, 5).map((t) => ['◆', `${t.trait}: ${t.evidence}`]))
    default:
      return null
  }
}

function defaultCards() {
  const h = S.headline
  return [
    { id: 'open', kind: 'headline-number', eyebrow: `Your ${DATA.year} in Claude Code`, big: `${fmt(h.sessions)} sessions`, body: `${h.claudeHours.toLocaleString()} hours with Claude at work, across ${h.activeDays} days.` },
    { id: 'tokens', kind: 'tokens', eyebrow: 'At API prices', big: money(h.tokens.cost), body: `${fmt(h.tokens.output)} output tokens and ${fmt(h.tokens.cacheRead)} cache reads.` },
    { id: 'models', kind: 'model-eras', eyebrow: 'Model eras', big: `${Object.keys(S.models).length} models`, body: 'When each one carried the work.' },
    { id: 'parallel', kind: 'parallelism', eyebrow: 'Parallelism', big: `${S.parallelism.agentPeak.max} agents`, body: `at once, on ${S.parallelism.agentPeak.at.slice(0, 10)}.` },
    { id: 'tooling', kind: 'tooling', eyebrow: 'Your toolkit', big: `${Object.keys(S.tooling.skills).length} skills`, body: 'The ones you reached for most.' },
    ...(S.github ? [
      { id: 'prs', kind: 'headline-number', eyebrow: 'Shipped', big: `${S.github.totals.merged.toLocaleString()} PRs`, body: `${fmt(S.github.totals.linesMerged)} lines merged across ${S.github.totals.repos} repos.` },
      { id: 'areas', kind: 'product-eras', eyebrow: 'Where the work went', big: 'Month by month', body: 'The parts of the codebase each month went to.' },
      { id: 'records', kind: 'records', eyebrow: 'Records', big: 'Personal bests', body: '' },
    ] : []),
    { id: 'words', kind: 'words', eyebrow: 'In your words', big: `${fmt(S.words.promptsBySource.terminal ?? 0)} prompts`, body: 'What you said most.' },
  ]
}

// ---- deck ---------------------------------------------------------------------------------------
function buildDeck() {
  const cards = F?.cards?.length ? F.cards : defaultCards()
  const deck = $('#deck')
  const nav = el('div', { class: 'deck-nav' })
  // A kind's chart shows once, on its first card; later cards of the same kind are copy only.
  const shownKinds = new Set()
  const nodes = cards.map((c, i) => {
    const node = el('section', { class: `card g${i % 6}`, 'aria-roledescription': 'slide', 'aria-label': `${i + 1} of ${cards.length}` },
      el('div', { class: 'eyebrow' }, c.eyebrow),
      el('div', { class: `big${String(c.big).length > 14 ? ' wordy' : ''}` }, c.big),
      c.body ? el('div', { class: 'body' }, c.body) : null,
    )
    const v = shownKinds.has(c.kind) ? null : visualFor(c.kind)
    shownKinds.add(c.kind)
    if (v) node.append(el('div', { class: 'visual' }, v))
    deck.append(node)
    nav.append(el('button', { 'aria-label': `card ${i + 1}`, onclick: () => show(i) }))
    return node
  })
  deck.append(nav,
    el('button', { class: 'deck-arrow prev', 'aria-label': 'previous', onclick: () => show(cur - 1) }, '‹'),
    el('button', { class: 'deck-arrow next', 'aria-label': 'next', onclick: () => show(cur + 1) }, '›'),
    el('div', { class: 'deck-hint' }, '← → to move · scroll down for the year'))
  let cur = 0
  function show(i) {
    cur = Math.max(0, Math.min(nodes.length - 1, i))
    nodes.forEach((n, j) => n.classList.toggle('active', j === cur))
    ;[...nav.children].forEach((b, j) => b.classList.toggle('on', j === cur))
  }
  document.addEventListener('keydown', (e) => {
    if (deck.getBoundingClientRect().bottom < 100) return
    if (e.key === 'ArrowRight') show(cur + 1)
    if (e.key === 'ArrowLeft') show(cur - 1)
  })
  show(0)
}

// ---- timeline -----------------------------------------------------------------------------------
function buildTimeline() {
  const W = 1200, left = 120, right = 16
  const y0 = Date.parse(`${DATA.year}-01-01`), y1 = Date.parse(`${DATA.year + 1}-01-01`)
  const x = (iso) => left + ((Date.parse(iso) - y0) / (y1 - y0)) * (W - left - right)
  const tip = $('#tooltip')
  const showTip = (e, html) => {
    tip.innerHTML = html
    tip.style.display = 'block'
    const r = tip.getBoundingClientRect()
    tip.style.left = `${Math.min(e.clientX + 14, innerWidth - r.width - 8)}px`
    tip.style.top = `${Math.min(e.clientY + 14, innerHeight - r.height - 8)}px`
  }
  const hideTip = () => (tip.style.display = 'none')
  const enabled = new Set(LANES.map((l) => l.key))

  const filters = $('#filters')
  for (const lane of LANES) {
    filters.append(el('button', {
      'aria-pressed': 'true', style: `--c:${lane.color}`,
      onclick: (e) => {
        if (enabled.has(lane.key)) enabled.delete(lane.key)
        else enabled.add(lane.key)
        e.target.setAttribute('aria-pressed', String(enabled.has(lane.key)))
        draw()
      },
    }, lane.label))
  }
  $('#legend').append(...LANES.map((l) => el('span', { style: `--c:${l.color}` }, l.label)),
    el('span', { style: '--c:transparent;border:1px dashed' }, 'dashed ring: not confirmed by the fact-check'))

  let weeks = DATA.weeks
  const events = (F?.timeline ?? [])
  const holder = $('#timeline')
  function draw() {
    holder.innerHTML = ''
    let y = 0
    const parts = []
    // months grid
    const height = 30 + 60 + 70 + 50 + LANES.length * 46 + 10
    for (let m = 0; m < 12; m++) {
      const mx = x(`${DATA.year}-${String(m + 1).padStart(2, '0')}-01`)
      parts.push(svg('line', { x1: mx, x2: mx, y1: 0, y2: height, class: 'grid' }), svg('text', { x: mx + 4, y: 12 }, document.createTextNode(MONTHS[m])))
    }
    y = 20
    // eras
    for (const era of F?.eras ?? []) {
      const ex = x(era.start), ew = Math.max(2, x(era.end) - ex)
      const i = (F.eras.indexOf(era) % 6) + 1
      const clipId = `era-clip-${F.eras.indexOf(era)}`
      const g = svg('g', { class: 'era' },
        svg('clipPath', { id: clipId }, svg('rect', { x: ex, y, width: ew - 6, height: 34 })),
        svg('rect', { x: ex + 1, y, width: ew - 2, height: 34, rx: 6, fill: `var(--series-${i})` }),
        // Shrink a long name to fit its era (about 0.6em per character), down to 9px, then clip.
        svg('text', { x: ex + 7, y: y + 21, 'clip-path': `url(#${clipId})`, style: `font-size:${Math.max(9, Math.min(12, (ew - 14) / (era.name.length * 0.6)))}px` }, document.createTextNode(era.name)))
      g.addEventListener('mousemove', (e) => showTip(e, `<b>${era.name}</b><span class="muted">${era.start} → ${era.end}</span><br>${era.summary}`))
      g.addEventListener('mouseleave', hideTip)
      parts.push(g)
    }
    parts.push(svg('text', { x: 0, y: y + 21, class: 'lane-label' }, document.createTextNode('Eras')))
    y += 50
    // weekly cost (area) and PRs merged (bars), each on its own axis
    const maxCost = Math.max(...weeks.map((w) => w.cost), 1)
    const maxPr = Math.max(...weeks.map((w) => w.merged), 1)
    const wx = (w) => x(w.start)
    const ww = (W - left - right) / 53
    const area = weeks.map((w, i) => `${i ? 'L' : 'M'}${wx(w) + ww / 2},${y + 50 - (w.cost / maxCost) * 50}`).join(' ')
    parts.push(
      svg('text', { x: 0, y: y + 20, class: 'lane-label' }, document.createTextNode('API-rate cost')),
      svg('text', { x: 0, y: y + 36 }, document.createTextNode(`per week, peak ${money(maxCost)}`)),
      svg('path', { d: `${area} L${wx(weeks.at(-1)) + ww / 2},${y + 50} L${wx(weeks[0]) + ww / 2},${y + 50} Z`, fill: 'var(--seq-low)', opacity: 0.6 }),
      svg('path', { d: area, fill: 'none', stroke: 'var(--seq-high)', 'stroke-width': 2 }),
    )
    y += 64
    parts.push(svg('text', { x: 0, y: y + 20, class: 'lane-label' }, document.createTextNode('PRs merged')),
      svg('text', { x: 0, y: y + 36 }, document.createTextNode(`per week, peak ${maxPr}`)))
    for (const w of weeks) {
      const bh = (w.merged / maxPr) * 40
      parts.push(svg('rect', { x: wx(w) + 2, y: y + 44 - bh, width: ww - 4, height: Math.max(bh, 0.5), rx: 2, fill: 'var(--text-secondary)' }))
    }
    const statsTop = y - 64
    // a hit column per week over both charts: crosshair + tooltip, click for the week panel
    const cross = svg('line', { class: 'crosshair', y1: statsTop, y2: y + 44, visibility: 'hidden' })
    for (const w of weeks) {
      const hit = svg('rect', { class: 'hit', x: wx(w), y: statsTop, width: ww, height: y + 44 - statsTop })
      hit.addEventListener('mousemove', (e) => {
        cross.setAttribute('x1', wx(w) + ww / 2); cross.setAttribute('x2', wx(w) + ww / 2); cross.setAttribute('visibility', 'visible')
        showTip(e, `<b>Week of ${w.start}</b>${w.llm?.headline ? `${w.llm.headline}<br>` : ''}<span class="muted">${money(w.cost)} · ${w.merged} PRs merged · ${w.sessions} sessions</span>`)
      })
      hit.addEventListener('mouseleave', () => { hideTip(); cross.setAttribute('visibility', 'hidden') })
      hit.addEventListener('click', () => showWeek(w))
      parts.push(hit)
    }
    parts.push(cross)
    y += 60
    // lanes
    for (const lane of LANES) {
      const on = enabled.has(lane.key)
      parts.push(svg('text', { x: 0, y: y + 26, class: 'lane-label', opacity: on ? 1 : 0.35 }, document.createTextNode(lane.label)),
        svg('line', { x1: left, x2: W - right, y1: y + 22, y2: y + 22, class: 'grid' }))
      if (lane.key === 'model' && on) {
        // The model their own sessions mostly ran on, week by week; labelled where it changes.
        // A single week on another model is noise for "what were you driving": fold it into its neighbours.
        const main = weeks.map((w) => w.mainModel)
        for (let i = 1; i < main.length - 1; i++) if (main[i - 1] === main[i + 1] && main[i] !== main[i - 1]) main[i] = main[i - 1]
        weeks = weeks.map((w, i) => ({ ...w, mainModel: main[i] }))
        let runStart = 0
        weeks.forEach((w, i) => {
          const next = weeks[i + 1]
          if (next && next.mainModel === w.mainModel) return
          const first = weeks[runStart]
          runStart = i + 1
          if (!w.mainModel) return
          const sx = wx(first), ex = wx(w) + ww
          const band = svg('rect', { x: sx + 1, y: y + 30, width: Math.max(2, ex - sx - 2), height: 8, rx: 4, fill: lane.color, opacity: 0.45 })
          band.addEventListener('mousemove', (e) => showTip(e, `<b>${w.mainModel}</b><span class="muted">main model, weeks of ${first.start} → ${w.start}</span>`))
          band.addEventListener('mouseleave', hideTip)
          parts.push(band)
          if (ex - sx > w.mainModel.length * 6.5 + 8) parts.push(svg('text', { x: sx + 3, y: y + 50 }, document.createTextNode(w.mainModel)))
        })
      }
      if (on) {
        for (const ev of events.filter((e) => e.lane === lane.key)) {
          const r = 4 + ev.significance * 1.6
          const c = svg('circle', { cx: x(ev.date), cy: y + 22, r, fill: lane.color, class: `event${ev.check === 'unverifiable' || ev.check === 'unchecked' ? ' unverified' : ''}` })
          c.addEventListener('mousemove', (e) => showTip(e, `<b>${ev.title}</b><span class="muted">${ev.date}</span><br>${ev.description}`))
          c.addEventListener('mouseleave', hideTip)
          c.addEventListener('click', () => showEvent(ev))
          parts.push(c)
        }
      }
      y += 46
    }
    holder.append(svg('svg', { viewBox: `0 0 ${W} ${y + 10}`, role: 'img', 'aria-label': 'Timeline of the year' }, parts))
  }
  draw()

  const detail = $('#detail')
  function showEvent(ev) {
    detail.prepend(el('div', { class: 'panel' },
      el('h3', {}, ev.title),
      el('div', { class: 'muted' }, `${ev.date} · ${LANES.find((l) => l.key === ev.lane)?.label ?? ev.lane} · significance ${ev.significance}/5 · fact-check: ${ev.check ?? 'n/a'}`),
      el('p', {}, ev.description),
      el('div', { class: 'muted' }, `Evidence: ${ev.evidence}`)))
    while (detail.children.length > 4) detail.lastChild.remove()
  }
  function showWeek(w) {
    const l = w.llm
    detail.prepend(el('div', { class: 'panel' },
      el('h3', {}, l?.headline ?? `Week of ${w.start}`),
      el('div', { class: 'muted' }, `Week of ${w.start} · ${money(w.cost)} · ${w.merged} PRs merged · ${w.sessions} sessions${l?.mood ? ` · mood: ${l.mood}` : ''}`),
      l ? el('p', {}, l.summary) : null,
      l?.themes?.length ? el('div', { class: 'chips' }, l.themes.map((t) => el('span', {}, t))) : null,
      ...(l?.quotes ?? []).slice(0, 3).map((q) => el('blockquote', {}, q.text)),
      l?.workflowChanges?.length ? el('div', { class: 'muted' }, `Workflow: ${l.workflowChanges.join('; ')}`) : null))
    while (detail.children.length > 4) detail.lastChild.remove()
  }

  // table view of the events, for reading without the chart
  const tbody = $('#event-table tbody')
  for (const ev of events) {
    tbody.append(el('tr', {}, el('td', {}, ev.date), el('td', {}, LANES.find((l) => l.key === ev.lane)?.label ?? ev.lane), el('td', {}, ev.title), el('td', {}, ev.description), el('td', {}, ev.check ?? '')))
  }
}

function buildMoments() {
  const holder = $('#moments')
  if (!F) {
    holder.append(el('div', { class: 'panel' }, el('p', { class: 'muted' }, 'Run the wrapped workflow to add eras, moments and quotes.')))
    return
  }
  for (const m of F.topMoments ?? []) holder.append(el('div', { class: 'panel' }, el('h3', {}, m.title), el('div', { class: 'muted' }, m.date), el('p', {}, m.story)))
  for (const q of F.topQuotes ?? []) holder.append(el('div', { class: 'panel' }, el('blockquote', {}, q.text), el('div', { class: 'muted' }, `${q.date} · ${q.why}`)))
}

// Masks swearing in quotes for screenshots you'll share; the page opens with the words as you typed them.
const SWEARS = /\b(fuck\w*|shit\w*|bullshit|crap\w*|damn\w*|bastard\w*|wtf|ffs|bloody|arse\w*|ass(hole)?s?|dick\w*|piss\w*|cunt\w*|bollocks)\b/gi
const originals = new WeakMap()
function setClean(on) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('script, style')) continue
    if (on) {
      const masked = n.nodeValue.replace(SWEARS, (w) => w[0] + '*'.repeat(w.length - 1))
      if (masked !== n.nodeValue) { originals.set(n, n.nodeValue); n.nodeValue = masked }
    } else if (originals.has(n)) n.nodeValue = originals.get(n)
  }
}
let clean = false
new MutationObserver(() => { if (clean) setClean(true) }).observe(document.body, { childList: true, subtree: true })
$('#deck').append(el('button', { class: 'clean-toggle', 'aria-pressed': 'false', onclick: (e) => {
  clean = !clean
  setClean(clean)
  e.target.setAttribute('aria-pressed', String(clean))
  e.target.textContent = clean ? 'Language: clean' : 'Language: as typed'
} }, 'Language: as typed'))

buildDeck()
buildTimeline()
buildMoments()
