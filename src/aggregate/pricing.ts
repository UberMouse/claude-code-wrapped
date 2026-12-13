// First-party API list prices in USD per million tokens, for the "what this would have cost at API
// rates" figure. Cache writes are 1.25x input (5-minute TTL) and 2x input (1-hour TTL) on every
// model; cache reads vary by model, so each row states its own. Matched by longest id prefix.
interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Haiku 5.5 bills prompts over 100K tokens at a higher rate. */
  longPrompt?: { over: number; input: number; output: number };
}

const PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-1": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-opus-4": { input: 15, output: 75, cacheRead: 1.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    longPrompt: { over: 100_000, input: 0.5, output: 2.5 },
  },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  "claude-3-5-haiku": { input: 0.8, output: 4, cacheRead: 0.08 },
};

const PREFIXES = Object.keys(PRICES).sort((a, b) => b.length - a.length);

export function priceFor(model: string): Price | undefined {
  const id = model.replace(/^(us\.|global\.)?anthropic\./, "").replace(/\[1m\]$/, "");
  const key = PREFIXES.find((p) => id.startsWith(p));
  return key ? PRICES[key] : undefined;
}

/** Cost in USD of one message's usage; undefined for a model with no known price. */
export function costOf(
  model: string,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite5m: number,
  cacheWrite1h: number,
): number | undefined {
  const p = priceFor(model);
  if (!p) return undefined;
  const prompt = input + cacheRead + cacheWrite5m + cacheWrite1h;
  const long = p.longPrompt && prompt > p.longPrompt.over ? p.longPrompt : undefined;
  const inRate = long?.input ?? p.input;
  const outRate = long?.output ?? p.output;
  const readRate = long ? p.cacheRead * (long.input / p.input) : p.cacheRead;
  return (
    (input * inRate + output * outRate + cacheRead * readRate + cacheWrite5m * inRate * 1.25 + cacheWrite1h * inRate * 2) /
    1_000_000
  );
}
