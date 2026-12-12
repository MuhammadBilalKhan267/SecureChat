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
type Blocked = { root: HTMLElement; reason: string };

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
  const sender = element
    .querySelector(s.sender)
    ?.getAttribute("aria-label")
    ?.trim();
  const author = authorLabel(element);
  let outgoing: boolean | undefined;
  if (own !== inbound) outgoing = own;
  else if (!own && sender?.endsWith(":")) outgoing = false;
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
  if (!header || !footer) return { root, reason: "Chat controls unavailable" };
  const me = account();
  if (!me) return { root, reason: "Account ID unavailable" };
  const title = clean(
    header.querySelector<HTMLElement>(s.title)?.innerText ?? "",
  );
  if (!title) return { root, reason: "Chat header unavailable" };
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
      return { root, reason: "Conflicting chat IDs" };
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
  if (!elements.length) return { root, reason: "Load a message first" };
  const mode = conversationMode(header);
  if (!mode) return { root, reason: "Chat type unavailable" };
  if (
    elements.some(
      (el) =>
        !(
          /^[a-zA-Z0-9-]{12,128}$/.test(el.dataset.id!) &&
          el.dataset.testid === "conv-msg-" + el.dataset.id
        ),
    )
  )
    return { root, reason: "Unsupported message IDs" };
  return {
    root,
    header,
    footer,
    opaque: true,
    rows: elements.map((el) => opaqueRow(el, mode)),
    chat: { address: me + "/opaque/" + mode, title, mode },
  };
}

export function sameConversation(a: Route, b: Route) {
  if (
    a.root !== b.root ||
    a.header !== b.header ||
    a.footer !== b.footer ||
    a.chat.address !== b.chat.address ||
    a.chat.title !== b.chat.title ||
    a.opaque !== b.opaque
  )
    return false;
  if (!a.opaque) return true;
  const anchors = new Set(a.rows.map((row) => row.id));
  return b.rows.some((row) => anchors.has(row.id));
}

function authorLabel(element: HTMLElement) {
  const value =
    element.getAttribute("data-pre-plain-text") ??
    element.querySelector(s.metadata)?.getAttribute("data-pre-plain-text");
  return clean(value?.match(/^.*?\]\s*(.+):\s*$/)?.[1] ?? "");
}

const expanded = new WeakSet<HTMLElement>();
export function wireText(element: HTMLElement) {
  const parts = Array.from(
    element.querySelectorAll<HTMLElement>(s.body),
  ).filter((part) => !part.closest(s.quoted));
  const value = parts.at(-1)?.textContent?.trim() ?? "";
  if (value.startsWith("SC1.")) {
    const expand = element.querySelector<HTMLElement>(s.expand);
    if (expand && !expanded.has(expand) && !expand.closest(s.quoted)) {
      expanded.add(expand);
      expand.click();
      return "";
    }
  }
  return value;
}
export function inbox(route: Route) {
  const rows: Row[] = [];
  let size = 0;
  for (const { id, element, author, outgoing } of route.rows
    .slice(-160)
    .reverse()) {
    if (outgoing || !author) continue;
    const wire = wireText(element);
    if (!wire.startsWith("SC1.") || wire.length > 44100) continue;
    size += wire.length;
    if (size > 3000000) break;
    const label =
      route.chat.mode === "direct"
        ? route.chat.title
        : authorLabel(element) || "Group member";
    rows.push({ id, author, label, wire });
  }
  return rows.reverse();
}
