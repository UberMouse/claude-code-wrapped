import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { parentPort } from "node:worker_threads";
import { classifyUserText, textOfContent } from "./humanPrompts.ts";
import { IDLE_GAP_MS, type MessageUsage, type SessionRecord } from "./transcriptRecord.ts";

export interface WorkItem {
  file: string;
  mtimeMs: number;
  size: number;
  kind: SessionRecord["kind"];
  projectDir: string;
  sessionId: string;
  parentSessionId?: string;
  agentType?: string;
  workflowId?: string;
  /** Where to write the conversation text for digests; main sessions only. */
  textOut?: string;
}

const KEEP_TYPED = new Set(["pr-link", "custom-title", "agent-name", "worktree-state"]);
const MAX_PROMPT_CHARS = 4000;
const MAX_CLAUDE_TEXT_CHARS = 1500;

function hashId(id: string): number {
  // Two FNV-1a passes with different seeds, folded into 52 bits so it stays an exact JS number.
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0) * 0x100000 + ((b >>> 0) & 0xfffff);
}

function bashHead(command: string): string {
  let cmd = command.trim();
  // `cd x && real-command` is how most commands start; the interesting part is after it.
  for (;;) {
    const m = /^(?:cd\s+\S+|export\s+\S+|[A-Z_][A-Z0-9_]*=\S*)\s*(?:&&|;)?\s*/.exec(cmd);
    if (!m || m[0].length === 0) break;
    cmd = cmd.slice(m[0].length);
  }
  const head = cmd.split(/\s+/)[0] ?? "";
  return head.split("/").pop()?.replace(/[^\w.+-]/g, "") || "(other)";
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function count(map: Record<string, { n: number; first: string }>, key: string, ts: string): void {
  const entry = map[key];
  if (entry) {
    entry.n += 1;
    if (ts && ts < entry.first) entry.first = ts;
  } else map[key] = { n: 1, first: ts };
}

async function processFile(item: WorkItem): Promise<SessionRecord> {
  const rec: SessionRecord = {
    file: item.file,
    mtimeMs: item.mtimeMs,
    size: item.size,
    kind: item.kind,
    projectDir: item.projectDir,
    sessionId: item.sessionId,
    parentSessionId: item.parentSessionId,
    agentType: item.agentType,
    workflowId: item.workflowId,
    gitBranches: [],
    intervals: [],
    models: [],
    messages: [],
    versions: {},
    tools: {},
    skills: {},
    agents: {},
    workflows: {},
    bash: {},
    commands: {},
    prompts: [],
    interrupts: 0,
    inboxAnswered: 0,
    inboxTookRecommendation: 0,
    prLinks: [],
    hasText: false,
  };
  const seenMessages = new Set<string>();
  const branches = new Set<string>();
  const modelIndex = new Map<string, number>();
  const text: string[] = [];
  let spanStart = 0;
  let spanEnd = 0;

  const touch = (ts: string | undefined): void => {
    if (!ts) return;
    const ms = Date.parse(ts);
    if (Number.isNaN(ms)) return;
    if (!rec.first || ts < rec.first) rec.first = ts;
    if (!rec.last || ts > rec.last) rec.last = ts;
    if (spanEnd !== 0 && ms - spanEnd <= IDLE_GAP_MS && ms >= spanStart) {
      spanEnd = Math.max(spanEnd, ms);
    } else {
      if (spanEnd !== 0) rec.intervals.push([spanStart, spanEnd]);
      spanStart = ms;
      spanEnd = ms;
    }
  };

  const lines = createInterface({ input: createReadStream(item.file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.length === 0) continue;
    if (line.startsWith('{"type":"')) {
      const type = line.slice(9, line.indexOf('"', 9));
      if (!KEEP_TYPED.has(type)) continue;
    } else if (!line.includes('"type":"assistant"') && line.includes('"tool_use_id"')) {
      // Tool results are the bulk of the bytes; only their timestamp matters here.
      touch(/"timestamp":"([^"]+)"/.exec(line)?.[1]);
      continue;
    } else if (line.lastIndexOf('"attachment":{', 200) !== -1) {
      touch(/"timestamp":"([^"]+)"/.exec(line)?.[1]);
      continue;
    }

    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    switch (r.type) {
      case "pr-link":
        // The harness re-writes the link on every turn; keep the first sighting.
        if (!rec.prLinks.some((l) => l.repo === r.prRepository && l.number === r.prNumber)) {
          rec.prLinks.push({ repo: r.prRepository, number: r.prNumber, ts: r.timestamp });
        }
        continue;
      case "custom-title":
        rec.title = r.customTitle;
        continue;
      case "agent-name":
        rec.title ??= r.agentName;
        continue;
      case "worktree-state":
        rec.worktreeName ??= r.worktreeSession?.worktreeName;
        continue;
    }

    const ts: string = r.timestamp ?? "";
    touch(ts);
    if (r.cwd && !rec.cwd) rec.cwd = r.cwd;
    if (r.gitBranch) branches.add(r.gitBranch);
    if (r.entrypoint && !rec.entrypoint) rec.entrypoint = r.entrypoint;
    if (r.version && ts && (!rec.versions[r.version] || ts < rec.versions[r.version])) {
      rec.versions[r.version] = ts;
    }

    if (r.type === "assistant") {
      const msg = r.message;
      if (!msg) continue;
      // A streamed reply is written as one record per content block, each repeating the usage.
      if (msg.id && !seenMessages.has(msg.id) && msg.model && msg.model !== "<synthetic>") {
        seenMessages.add(msg.id);
        let mi = modelIndex.get(msg.model);
        if (mi === undefined) {
          mi = rec.models.length;
          rec.models.push(msg.model);
          modelIndex.set(msg.model, mi);
        }
        const u = msg.usage ?? {};
        const cw1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
        const cwTotal = u.cache_creation_input_tokens ?? 0;
        const usage: MessageUsage = [
          hashId(msg.id),
          Date.parse(ts) || 0,
          mi,
          u.input_tokens ?? 0,
          u.output_tokens ?? 0,
          u.cache_read_input_tokens ?? 0,
          Math.max(0, cwTotal - cw1h),
          cw1h,
        ];
        rec.messages.push(usage);
      }
      for (const block of Array.isArray(msg.content) ? msg.content : []) {
        if (block?.type === "text" && item.textOut && block.text?.trim()) {
          text.push(JSON.stringify({ ts, who: "claude", text: block.text.slice(0, MAX_CLAUDE_TEXT_CHARS) }));
        }
        if (block?.type !== "tool_use") continue;
        const name: string = block.name ?? "?";
        bump(rec.tools, name.startsWith("mcp__") ? `mcp:${name.split("__")[1]}` : name);
        const input = block.input ?? {};
        if (name === "Skill" && input.skill) count(rec.skills, String(input.skill), ts);
        if (name === "Agent" || name === "Task") count(rec.agents, String(input.subagent_type ?? "general-purpose"), ts);
        if (name === "Workflow") {
          const wfName =
            input.name ?? /name:\s*['"]([^'"]+)['"]/.exec(String(input.script ?? ""))?.[1] ?? "(inline)";
          count(rec.workflows, String(wfName), ts);
        }
        if (name === "Bash" && typeof input.command === "string") bump(rec.bash, bashHead(input.command));
      }
      continue;
    }

    if (r.type === "user" && !r.isSidechain && item.kind === "main") {
      const content = textOfContent(r.message?.content);
      if (content === undefined) continue;
      const c = classifyUserText(ts, content, r.isMeta === true);
      if (c.kind === "interrupt") rec.interrupts += 1;
      if (c.kind !== "prompt") continue;
      if (c.answers) {
        rec.inboxAnswered += c.answers.answered;
        rec.inboxTookRecommendation += c.answers.tookRecommendation;
      }
      const p = c.prompt;
      if (p.source === "command" && p.command) count(rec.commands, p.command, ts);
      p.text = p.text.slice(0, MAX_PROMPT_CHARS);
      if (p.text.length > 0) {
        rec.prompts.push(p);
        if (item.textOut) text.push(JSON.stringify({ ts, who: "human", source: p.source, text: p.text }));
      }
    }
  }
  if (spanEnd !== 0) rec.intervals.push([spanStart, spanEnd]);
  rec.gitBranches = [...branches];

  if (item.textOut && text.length > 0) {
    await mkdir(dirname(item.textOut), { recursive: true });
    await writeFile(item.textOut, text.join("\n") + "\n");
    rec.hasText = true;
  }
  return rec;
}

parentPort?.on("message", async (item: WorkItem) => {
  try {
    parentPort?.postMessage({ ok: true, record: await processFile(item) });
  } catch (error) {
    parentPort?.postMessage({ ok: false, file: item.file, error: String(error) });
  }
});
