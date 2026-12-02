// The page's own markup is a contract: a missing element is a broken page, so say which one.
export function $<E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E {
  const el = root.querySelector<E>(selector);
  if (!el) throw new Error(`page has no ${selector}`);
  return el;
}
