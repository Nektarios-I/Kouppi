/**
 * Shows the page in Greek by changing texts just before they are painted.
 *
 * The components stay in English, so a new screen cannot forget a translation call, and messages
 * from the game server are covered too. A test fails when a text has no Greek in lib/greek.ts.
 * What players write (names, chat) sits in elements with translate="no" and is never touched.
 */
import { toGreek } from "@/lib/i18n";

const ATTRIBUTES = ["aria-label", "title", "placeholder", "alt"];
const SKIP = '[translate="no"], script, style, textarea, [contenteditable="true"]';

type Shown = { english: string; shown: string };

export function startGreek(root: HTMLElement): () => void {
  const texts = new Map<Text, Shown>();
  const attributes = new Map<Element, Map<string, Shown>>();

  /** The page may have written a new English text since; otherwise the old one still counts. */
  const next = (now: string, before?: Shown): Shown => {
    const english = before && now === before.shown ? before.english : now;
    return { english, shown: toGreek(english) };
  };

  function doText(node: Text) {
    if (node.parentElement?.closest(SKIP)) return;
    const now = node.nodeValue ?? "";
    const result = next(now, texts.get(node));
    if (result.shown === result.english) texts.delete(node);
    else texts.set(node, result);
    if (now !== result.shown) node.nodeValue = result.shown;
  }

  function doAttribute(element: Element, name: string) {
    const now = element.getAttribute(name);
    if (now === null || element.closest(SKIP)) return;
    const mine = attributes.get(element) ?? new Map<string, Shown>();
    const result = next(now, mine.get(name));
    if (result.shown === result.english) return;
    mine.set(name, result);
    attributes.set(element, mine);
    if (now !== result.shown) element.setAttribute(name, result.shown);
  }

  function doAll(node: Node) {
    if (node instanceof Text) return doText(node);
    if (!(node instanceof Element)) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) doText(walker.currentNode as Text);
    for (const element of [node, ...node.querySelectorAll(ATTRIBUTES.map((a) => `[${a}]`).join())])
      for (const name of ATTRIBUTES) doAttribute(element, name);
  }

  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "characterData") doText(change.target as Text);
      else if (change.type === "attributes") doAttribute(change.target as Element, change.attributeName!);
      else change.addedNodes.forEach(doAll);
    }
    observer.takeRecords(); // only our own changes
    if (texts.size > 1500) for (const node of texts.keys()) if (!node.isConnected) texts.delete(node);
    if (attributes.size > 500) for (const element of attributes.keys()) if (!element.isConnected) attributes.delete(element);
  });
  doAll(root);
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });

  return () => {
    observer.disconnect();
    for (const [node, { english, shown }] of texts) if (node.nodeValue === shown) node.nodeValue = english;
    for (const [element, mine] of attributes)
      for (const [name, { english, shown }] of mine)
        if (element.getAttribute(name) === shown) element.setAttribute(name, english);
  };
}
