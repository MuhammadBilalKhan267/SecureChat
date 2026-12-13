import type { Chat } from "../protocol/conversation.ts";
import type { Row } from "../protocol/transport.ts";
import { selectors as s } from "./whatsappSelectors.ts";

export function parseRow(id: string) {
  const match =
    /^(true|false)_([0-9]+(?:-[0-9]+)?@(g\.us|c\.us|s\.whatsapp\.net|lid))_[A-Za-z0-9-]+(?:_([0-9]+(?::[0-9]+)?@(?:c\.us|lid|s\.whatsapp\.net)))?$/.exec(
      id,
    );
  if (!match) return;
  const group = match[3] === "g.us";
  const outgoing = match[1] === "true";
  return {
    outgoing,
    jid: match[2]!,
    group,
    author: outgoing ? "self" : group ? match[4] : match[2],
  };
}

function account() {
  try {
    for (const field of ["last-wid-md", "last-wid", "WALid"]) {
      const raw = localStorage.getItem(field)?.trim();
      if (!raw || raw === "null") continue;
      const value: unknown = raw.startsWith('"') ? JSON.parse(raw) : raw;
      if (typeof value !== "string") return;
      const match = /^(\d+)(?::\d+)?@(c\.us|s\.whatsapp\.net|lid)$/.exec(value);
      if (match) return match[1];
      return;
    }
  } catch {
    // Storage may be unavailable or contain an unsupported account format.
    return;
  }
}
const clean = (label: string) =>
  label
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .slice(0, 80);

type Panel = { root: HTMLElement; header: HTMLElement; footer: HTMLElement };
type MessageRow = {
  id: string;
  element: HTMLElement;
  outgoing: boolean | undefined;
  author: string | undefined;
};
export type Route = Panel & { chat: Chat; rows: MessageRow[]; opaque: boolean };
type Blocked = { root: HTMLElement; reason: string; rendering?: true };

function conversationMode(header: HTMLElement) {
  const info = header.querySelector(s.info);
  const kind = (
    info?.getAttribute("aria-label") ||
    info?.getAttribute("title") ||
    ""
  )
    .toLowerCase()
    .trim();
  if (/^(?:(?:click here for|view|open) )?contact info(?:rmation)?$/.test(kind))
    return "direct";
  if (/^(?:(?:click here for|view|open) )?group info(?:rmation)?$/.test(kind))
    return "group";
}

// Newer WhatsApp versions expose only the message ID in data-id. Direction
// and author have to be read independently, even for consecutive bubbles.
function opaqueRow(element: HTMLElement, mode: Chat["mode"]): MessageRow {
  function has(selector: string) {
    return (
      element.matches(selector) ||
      Array.from(element.querySelectorAll(selector)).some(
        (node) => !node.closest(s.quoted),
      )
    );
  }
  const own = has(s.outgoing);
  const inbound = has(s.incoming);
  const author = authorLabel(element);
  let outgoing: boolean | undefined;
  if (own !== inbound) outgoing = own;
  else if (
    !own &&
    Array.from(element.querySelectorAll(s.sender)).some((node) => {
      if (
        node.closest(s.quoted) ||
        node.closest(s.decorations) ||
        node.closest(s.body)
      )
        return false;
      const sender = node.getAttribute("aria-label")?.trim();
      return sender?.endsWith(":") || (author && sender === author);
    })
  )
    outgoing = false;
  return {
    id: element.dataset.id!,
    element,
    outgoing,
    author:
      outgoing === false
        ? mode === "direct"
          ? "peer"
          : author || undefined
        : undefined,
  };
}

export function inspect(): Route | Blocked | undefined {
  const root = document.querySelector<HTMLElement>(s.conversation);
  if (!root) return;
  const header = root.querySelector<HTMLElement>(s.header);
  const footer = root.querySelector<HTMLElement>(s.footer);
  if (!header || !footer)
    return { root, reason: "Open a chat to get started." };
  const me = account();
  if (!me)
    return {
      root,
      reason: "Can't identify your account. Refresh WhatsApp Web.",
    };
  const title = clean(
    header.querySelector<HTMLElement>(s.title)?.innerText ?? "",
  );
  if (!title)
    return { root, reason: "Waiting for the chat to load.", rendering: true };
  const list = root.querySelector(s.messages) ?? root;
  const elements = Array.from(list.querySelectorAll<HTMLElement>(s.row)).filter(
    (e) => !e.closest(s.quoted),
  );
  const legacy = elements.flatMap((element) => {
    const id = element.dataset.id!;
    const parsed = parseRow(id);
    return parsed ? [{ id, element, ...parsed }] : [];
  });
  const original = legacy[0];
  if (original) {
    if (
      legacy.length !== elements.length ||
      legacy.some((row) => row.jid !== original.jid)
    )
      return {
        root,
        reason: "Can't identify this chat. Reopen it in WhatsApp.",
      };
    return {
      root,
      header,
      footer,
      rows: legacy,
      opaque: false,
      chat: {
        address: me + "/" + original.jid,
        title,
        mode: original.group ? "group" : "direct",
      },
    };
  }
  if (!elements.length)
    return { root, reason: "Load a message first.", rendering: true };
  const mode = conversationMode(header);
  if (!mode)
    return {
      root,
      reason: "Can't identify this chat. Try setting WhatsApp to English.",
    };
  if (
    elements.some(
      (el) =>
        !(
          /^[a-zA-Z0-9-]{12,128}$/.test(el.dataset.id!) &&
          el.dataset.testid === "conv-msg-" + el.dataset.id
        ),
    )
  )
    return { root, reason: "This conversation isn't supported." };
  return {
    root,
    header,
    footer,
    opaque: true,
    rows: elements.map((el) => opaqueRow(el, mode)),
    chat: { address: me + "/opaque/" + mode, title, mode },
  };
}

// A virtualized list can temporarily lose every original ID while a long
// draft grows. Only a verified match permits a write, never the title alone.
export function compareRoute(a: Route, b: ReturnType<typeof inspect>) {
  if (!b || a.root !== b.root) return "changed";
  if ("reason" in b) return b.rendering ? "unverified" : "changed";
  if (
    a.header !== b.header ||
    a.footer !== b.footer ||
    a.chat.address !== b.chat.address ||
    a.chat.title !== b.chat.title ||
    a.opaque !== b.opaque
  )
    return "changed";
  if (!a.opaque) return "same";
  const anchors = new Set(a.rows.map((row) => row.id));
  return b.rows.some((row) => anchors.has(row.id)) ? "same" : "unverified";
}

function authorLabel(element: HTMLElement) {
  const value =
    element.getAttribute("data-pre-plain-text") ??
    element.querySelector(s.metadata)?.getAttribute("data-pre-plain-text");
  return clean(value?.match(/^.*?\]\s*(.+):\s*$/)?.[1] ?? "");
}

const expanded = new WeakMap<HTMLElement, string>();

// A single message can contain several selectable spans, including nested
// matches. Walk each text node once, excluding quotes, controls and time labels.
export function visiblePayload(element: HTMLElement) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let value = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      !parent?.closest(s.body) ||
      parent.closest(s.quoted) ||
      parent.closest(s.decorations)
    )
      continue;
    const control = parent.closest(s.readMore);
    if (control && element.contains(control) && !control.querySelector(s.body))
      continue;
    if (parent.closest(s.expand)) continue;
    value += node.textContent;
    if (value.length > 50000) return "";
  }
  return value.replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

export function wireText(element: HTMLElement) {
  const value = visiblePayload(element);
  if (value.startsWith("SC1.")) {
    const expand =
      element.querySelector<HTMLElement>(s.expand) ??
      Array.from(element.querySelectorAll<HTMLElement>(s.readMore)).find(
        (node) =>
          /^read more$/i.test(
            (node.getAttribute("aria-label") ?? node.textContent ?? "").trim(),
          ) && !node.closest(s.quoted),
      );
    if (expand && !expand.closest(s.quoted)) {
      if (expanded.get(expand) !== value) {
        expanded.set(expand, value);
        expand.click();
      }
      return "";
    }
  }
  return value;
}
export function transportRows(route: Route) {
  const rows: Row[] = [];
  const sent: string[] = [];
  let size = 0;
  for (const { id, element, author, outgoing } of route.rows
    .slice(-160)
    .reverse()) {
    if (outgoing === undefined) continue;
    const wire = wireText(element);
    if (!wire.startsWith("SC1.") || wire.length > 44100) continue;
    size += wire.length;
    if (size > 3000000) break;
    if (outgoing) {
      sent.push(wire);
      continue;
    }
    if (!author) continue;
    const label =
      route.chat.mode === "direct"
        ? route.chat.title
        : authorLabel(element) || "Group member";
    rows.push({ id, author, label, wire });
  }
  return { rows: rows.reverse(), sent };
}
