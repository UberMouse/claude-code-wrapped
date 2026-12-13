// Transcript "user" records mix what the person typed with everything the harness injects in the
// user's place (tool results, reminders, plugin messages, compaction summaries, skill bodies).
// This module separates the person's own words from the rest.

export type PromptSource = "terminal" | "inbox" | "command" | "shell";

export interface HumanPrompt {
  ts: string;
  source: PromptSource;
  text: string;
  /** Slash command name, without the slash, for source "command". */
  command?: string;
}

export type Classified =
  | { kind: "prompt"; prompt: HumanPrompt; answers?: InboxAnswers }
  | { kind: "interrupt" }
  | { kind: "noise" };

export interface InboxAnswers {
  answered: number;
  tookRecommendation: number;
}

const NOISE_PREFIXES = [
  "<system-reminder>",
  "<task-notification>",
  "<local-command-",
  "<bash-stdout>",
  "<bash-stderr>",
  "Caveat:",
  "Another Claude session",
  "This session is being continued from a previous conversation",
  "Base directory for this skill:",
  "<cross-session-message",
  "<event ",
];

export function textOfContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block?.type === "tool_result") return undefined;
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

export function classifyUserText(ts: string, raw: string, isMeta: boolean): Classified {
  const text = raw.trim();
  if (text.startsWith("[Request interrupted by user")) return { kind: "interrupt" };
  if (isMeta || text.length === 0) return { kind: "noise" };

  const command = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() ?? "";
    return { kind: "prompt", prompt: { ts, source: "command", command: command[1], text: args } };
  }
  const shell = /^<bash-input>([\s\S]*?)<\/bash-input>/.exec(text);
  if (shell) return { kind: "prompt", prompt: { ts, source: "shell", text: shell[1].trim() } };

  if (/^The [\w-]+ plugin sent a message:/.test(text)) return classifyPluginMessage(ts, text);
  if (NOISE_PREFIXES.some((p) => text.startsWith(p))) return { kind: "noise" };
  return { kind: "prompt", prompt: { ts, source: "terminal", text } };
}

const INBOX_BODY_END = [
  "[for context",
  "Your checklist here",
  "An answer that asks something back",
  "Plannotator Inbox is on:",
  "This is how Claude Code surfaces",
  "You joined the person's Plannotator Inbox",
  "If these answers start work",
];

/**
 * Only Plannotator Inbox messages carry the person's words; other plugin messages are automation.
 * The person's text sits between the `[Thread …]` / `[Replying to …]` header lines and the
 * boilerplate footer the plugin appends.
 */
function classifyPluginMessage(ts: string, text: string): Classified {
  const fromPerson =
    text.includes("This is a user reply from Plannotator Inbox") ||
    text.includes("The person started a new thread with you");
  if (!fromPerson) return { kind: "noise" };

  const lines = text.split("\n");
  let start = lines.findIndex((l) => l.startsWith("[Thread "));
  if (start === -1) return { kind: "noise" };
  start += 1;
  while (start < lines.length && lines[start].startsWith("[Replying to ")) start += 1;
  let end = start;
  while (end < lines.length && !INBOX_BODY_END.some((p) => lines[end].startsWith(p))) end += 1;
  const body = lines.slice(start, end).join("\n");

  const answersAt = body.indexOf("## Answers to your questions");
  const free = (answersAt === -1 ? body : body.slice(0, answersAt))
    .replace(/^Answered \d+ questions?\.?$/gm, "")
    .trim();
  const answerBlock = answersAt === -1 ? "" : body.slice(answersAt);
  const answered = (answerBlock.match(/^Answer:/gm) ?? []).length;
  const tookRecommendation = (answerBlock.match(/\(your recommendation\)/g) ?? []).length;
  const answers = answered > 0 ? { answered, tookRecommendation } : undefined;

  if (free.length === 0 && !answers) return { kind: "noise" };
  return { kind: "prompt", prompt: { ts, source: "inbox", text: free }, answers };
}
