// A screen states each fact once (AGENTS.md). `repeatedPhrases` finds the phrases a screen's visible text
// says more than once, so the appearance run can fail on them.
const UNITS = new Set(['ms', 's', 'sec', 'min', 'h', 'kb', 'mb', 'gb', 'fps', 'of', 'x', '×']);

// Numbers, durations, units and punctuation ("1,303 ms", "12:57", "6 of 6") carry no fact worth deduplicating.
function isOnlyFigures(phrase: string): boolean {
  return phrase
    .split(' ')
    .every(
      (word) => UNITS.has(word) || /^[\d\p{P}\p{S}]*$/u.test(word) || /^\d[\d.,:]*(ms|s|%|kb|mb|gb|fps|x)$/.test(word),
    );
}

function phrasesOf(text: string): string[] {
  return text
    .split(/\r?\n| · /)
    .map((part) => part.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((phrase) => [...phrase].length > 1 && !isOnlyFigures(phrase));
}

export function repeatedPhrases(texts: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const phrase of texts.flatMap(phrasesOf)) {
    if (seen.has(phrase)) repeated.add(phrase);
    seen.add(phrase);
  }
  return [...repeated];
}
