import type { HumanPrompt } from "./humanPrompts.ts";

export type SessionKind = "main" | "subagent" | "workflow-agent";

export interface Counted {
  n: number;
  first: string;
}

/**
 * One assistant API message: [idHash, epochMs, modelIndex, input, output, cacheRead,
 * cacheWrite5m, cacheWrite1h]. idHash lets the aggregator drop the copies a resumed or forked
 * session carries over from its parent file.
 */
export type MessageUsage = [number, number, number, number, number, number, number, number];

export interface SessionRecord {
  file: string;
  mtimeMs: number;
  size: number;
  kind: SessionKind;
  projectDir: string;
  sessionId: string;
  parentSessionId?: string;
  agentType?: string;
  workflowId?: string;
  cwd?: string;
  gitBranches: string[];
  title?: string;
  worktreeName?: string;
  entrypoint?: string;
  first?: string;
  last?: string;
  /** Active spans in epoch ms: consecutive records less than IDLE_GAP_MS apart. */
  intervals: [number, number][];
  models: string[];
  messages: MessageUsage[];
  /** Claude Code version → first timestamp seen. */
  versions: Record<string, string>;
  tools: Record<string, number>;
  skills: Record<string, Counted>;
  agents: Record<string, Counted>;
  workflows: Record<string, Counted>;
  bash: Record<string, number>;
  commands: Record<string, Counted>;
  prompts: HumanPrompt[];
  interrupts: number;
  inboxAnswered: number;
  inboxTookRecommendation: number;
  prLinks: { repo: string; number: number; ts?: string }[];
  /** Whether a text file with this session's conversation was written for the digests. */
  hasText: boolean;
}

export const IDLE_GAP_MS = 5 * 60_000;
