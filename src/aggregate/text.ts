// Pure helpers over the person's own prompts: corrections to Claude and pet phrases.

export interface CorrectionPattern {
  key: string;
  label: string;
  re: RegExp;
}

export const CORRECTIONS: CorrectionPattern[] = [
  { key: "no", label: "No, …", re: /^(no|nope|nah)\b[ ,.!]/i },
  { key: "wrong", label: "that's wrong / not right", re: /\b(that'?s|this is|it'?s) (wrong|not right|incorrect)\b/i },
  { key: "why-did-you", label: "why did you …", re: /\bwhy (did|would|are) you\b/i },
  { key: "stop", label: "stop", re: /\bstop\b/i },
  { key: "dont", label: "don't …", re: /\b(don'?t|do not|never)\b/i },
  { key: "revert", label: "revert / undo", re: /\b(revert|undo|roll ?back)\b/i },
  { key: "actually", label: "actually, …", re: /\bactually\b/i },
  { key: "i-said", label: "I said / I told you", re: /\b(i (said|told you|asked( you)?)|as i said)\b/i },
  { key: "not-what", label: "not what I …", re: /\bnot what i\b/i },
  { key: "still", label: "still broken / still wrong", re: /\bstill (broken|wrong|failing|not|doesn'?t|isn'?t)\b/i },
];

export function correctionsIn(text: string): string[] {
  return CORRECTIONS.filter((c) => c.re.test(text)).map((c) => c.key);
}

const STOPWORDS = new Set(
  (
    "a an the and or but if then so to of in on at for with from by as is are was were be been it its this that " +
    "these those i you we they he she me my your our their them us do does did have has had not no yes can could " +
    "would should will just also there here what which who when where how why all any some into out up about " +
    "than too very more most can't don't it's i'm i've that's let's ok okay"
  ).split(" "),
);

/** Word 2- to 4-grams that occur in a prompt, each counted once per prompt. */
export function phrasesIn(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/\S*[/\\]\S*/g, " ")
    .replace(/`[^`]*`/g, " ")
    .match(/[a-z][a-z']*/g);
  if (!words) return [];
  const out = new Set<string>();
  for (let n = 2; n <= 4; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n);
      if (STOPWORDS.has(gram[0]) || STOPWORDS.has(gram[n - 1])) continue;
      if (gram.every((w) => STOPWORDS.has(w))) continue;
      out.add(gram.join(" "));
    }
  }
  return [...out];
}

/** Keeps the top `limit` entries of a count map, dropping n-grams contained in a kept longer one with a similar count. */
export function topPhrases(counts: Map<string, number>, limit: number, minCount = 5): [string, number][] {
  const candidates = [...counts]
    .filter(([, n]) => n >= minCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit * 20);
  return candidates
    .filter(([p, n]) => !candidates.some(([q, qn]) => q !== p && q.includes(p) && qn >= n * 0.8))
    .slice(0, limit);
}
