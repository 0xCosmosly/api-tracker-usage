import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  getSidebarPreviewPairsRpc,
  type SidebarPreviewPair,
} from "../shared/sidebar-preview";

type TextNodeLike = {
  nodeType: 3;
  nodeValue: string | null;
};

type ElementNodeLike = {
  childNodes?: ArrayLike<NodeLike>;
  querySelectorAll?: (selector: string) => ArrayLike<NodeLike>;
};

type NodeLike = TextNodeLike | ElementNodeLike;

type DocumentLike = {
  hidden?: boolean;
  body?: ElementNodeLike | null;
  querySelectorAll?: (selector: string) => ArrayLike<NodeLike>;
};

type ObserverLike = {
  observe(target: object, options: Record<string, boolean>): void;
  disconnect(): void;
};

type WinLike = {
  document?: DocumentLike;
  top?: WinLike;
  MutationObserver?: new (callback: () => void) => ObserverLike;
  __apiTrackerSidebarPreviewOwner?: symbol;
};

const PINNED_VALUE_SELECTOR = '[data-testid="sidebar-usage-pinned-value"]';
const PINNED_VALUE_SELECTOR_SAFE = "[data-testid='sidebar-usage-pinned-value']";
const COMBINED_AMOUNT_PATTERN = /^(\s*)(\p{Sc}\s?-?[\d.,]+)\s*\/\s*(\p{Sc}\s?-?[\d.,]+)(\s*)$/u;
const REFRESH_MS = 5_000;

function appWindow(): WinLike {
  const self = globalThis as unknown as WinLike & { top?: WinLike };
  try {
    const top = self.top;
    if (top && top !== self && top.document) return top;
  } catch {
    // A cross-origin parent: fall back to this frame.
  }
  return self;
}

function parseAmount(text: string): number | null {
  const normalized = text.replace(/[^\d.-]/g, "");
  if (!normalized) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/**
 * Paseo's sidebar renders a used/limit balance as "$remaining/$total". API
 * Tracker wants the sidebar preview to show only the remaining dollar amount,
 * while the usage card keeps the combined balance and its progress bar.
 */
export function simplifySidebarUsageValue(
  text: string,
  pairs: readonly SidebarPreviewPair[],
): string {
  const match = COMBINED_AMOUNT_PATTERN.exec(text);
  if (!match) return text;
  const [, leading, firstAmount, secondAmount, trailing] = match;
  const first = parseAmount(firstAmount);
  const second = parseAmount(secondAmount);
  if (first === null || second === null) return text;
  const matchesPair = pairs.some(
    (pair) =>
      Math.abs(first - pair.remaining) < 0.005 && Math.abs(second - pair.total) < 0.005,
  );
  if (!matchesPair) return text;
  return `${leading ?? ""}${firstAmount}${trailing ?? ""}`;
}

function walkTextNodes(node: NodeLike, visit: (textNode: TextNodeLike) => void): void {
  const nodeType = (node as { nodeType?: number }).nodeType;
  if (nodeType === 3) {
    visit(node as TextNodeLike);
    return;
  }
  const children = (node as ElementNodeLike).childNodes;
  if (!children) return;
  for (let index = 0; index < children.length; index += 1) {
    walkTextNodes(children[index], visit);
  }
}

function applyPairs(doc: DocumentLike | undefined, pairs: readonly SidebarPreviewPair[]): void {
  if (!doc || pairs.length === 0) return;
  let elements: ArrayLike<NodeLike> | null = null;
  try {
    elements = doc.querySelectorAll?.(PINNED_VALUE_SELECTOR) ?? null;
  } catch {
    elements = null;
  }
  if (!elements) {
    try {
      elements = doc.querySelectorAll?.(PINNED_VALUE_SELECTOR_SAFE) ?? null;
    } catch {
      elements = null;
    }
  }
  if (!elements) return;
  for (let index = 0; index < elements.length; index += 1) {
    walkTextNodes(elements[index], (textNode) => {
      if (typeof textNode.nodeValue !== "string") return;
      const next = simplifySidebarUsageValue(textNode.nodeValue, pairs);
      if (next !== textNode.nodeValue) textNode.nodeValue = next;
    });
  }
}

/**
 * Keeps the built-in Usage sidebar preview showing just the remaining dollar
 * amount for API Tracker balances. Paseo's card and sidebar share one balance
 * shape, so the report keeps the combined used/limit shape for the card and
 * this client-side guard simplifies the sidebar's rendered value.
 */
export function startSidebarPreviewGuard(client: PluginClientContext): () => void {
  const w = appWindow();
  const doc = w.document;
  if (!doc) return () => {};
  if (w.__apiTrackerSidebarPreviewOwner) return () => {};
  const token = Symbol("api-tracker-sidebar-preview-owner");
  w.__apiTrackerSidebarPreviewOwner = token;
  let pairs: SidebarPreviewPair[] = [];
  let stopped = false;
  let observer: ObserverLike | null = null;

  const refreshPairs = async () => {
    if (stopped) return;
    try {
      const result = await client.rpc(getSidebarPreviewPairsRpc, {});
      if (!stopped) pairs = result.pairs;
    } catch {
      // The daemon may be restarting; keep the last known pairs.
    }
    if (!stopped) applyPairs(doc, pairs);
  };

  const Observer =
    w.MutationObserver ??
    (globalThis as unknown as { MutationObserver?: WinLike["MutationObserver"] }).MutationObserver;
  if (Observer && doc.body) {
    observer = new Observer(() => applyPairs(doc, pairs));
    observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
  }
  void refreshPairs();
  const timer = setInterval(() => void refreshPairs(), REFRESH_MS);

  return () => {
    stopped = true;
    clearInterval(timer);
    observer?.disconnect();
    if (w.__apiTrackerSidebarPreviewOwner === token) {
      delete w.__apiTrackerSidebarPreviewOwner;
    }
  };
}
