import type { Page } from 'playwright';
import { repeatedPhrases } from './repeated-phrases.ts';

// The visible text of one screen: every visible text node of the page and of each frame in it (a test page
// inside the remote's frame). Table cells and headers are left out: rows repeat column values, and headers label data rather than state facts.
const collect = `(() => {
  const skip = 'script, style, noscript, title, td, th';
  const walker = document.createTreeWalker(document.body ?? document, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || el.closest(skip) || !node.textContent.trim()) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    texts.push(node.textContent);
  }
  return texts;
})()`;

async function screenText(page: Page): Promise<string[]> {
  const parts = await Promise.all(
    page.frames().map((frame) => frame.evaluate<string[]>(collect).catch(() => [] as string[])),
  );
  return parts.flat();
}

// Screens that say something twice, collected for the appearance run to report with its other failures.
export const repeatProblems: string[] = [];

export async function checkNoRepeats(page: Page, screen: string): Promise<void> {
  const repeated = repeatedPhrases(await screenText(page));
  if (repeated.length) {
    repeatProblems.push(`${screen}: says the same thing twice: ${repeated.map((p) => JSON.stringify(p)).join(', ')}`);
  }
}
