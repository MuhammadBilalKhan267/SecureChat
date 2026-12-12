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
  const raw =
    localStorage.getItem("last-wid-md") ?? localStorage.getItem("last-wid");
  if (!raw) return;
  return /^"?(\d+)(?::\d+)?@(c\.us|s\.whatsapp\.net|lid)"?$/.exec(raw)?.[1];
}
const clean = (label: string) =>
  label
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .slice(0, 80);

export function active() {
  const root = document.querySelector<HTMLElement>(s.conversation);
  const header = root?.querySelector<HTMLElement>(s.header);
  const footer = root?.querySelector<HTMLElement>(s.footer);
  const me = account();
  if (!root || !header || !footer || !me) return;
  const title = clean(
    header.querySelector<HTMLElement>(s.title)?.innerText ?? "",
  );
  const rows = Array.from(root.querySelectorAll<HTMLElement>(s.row)).flatMap(
    (element) => {
      const id = element.dataset.id!;
      const parsed = parseRow(id);
      return parsed ? [{ id, element, ...parsed }] : [];
    },
  );
  const first = rows[0];
  if (!first || !title || rows.some((row) => row.jid !== first.jid)) return;
  const chat: Chat = {
    address: me + "/" + first.jid,
    mode: first.group ? "group" : "direct",
    title,
  };
  return { root, header, footer, chat, rows };
}
export type Route = NonNullable<ReturnType<typeof active>>;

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
    const meta =
      element.getAttribute("data-pre-plain-text") ??
      element.querySelector(s.metadata)?.getAttribute("data-pre-plain-text");
    const label =
      route.chat.mode === "direct"
        ? route.chat.title
        : clean(meta?.replace(/^.*?\]\s*/, "").replace(/:\s*$/, "") ?? "") ||
          "Group member";
    rows.push({ id, author, label, wire });
  }
  return rows.reverse();
}
