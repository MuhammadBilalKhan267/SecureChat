import {
  inspect,
  sameConversation,
  wireText,
  type Route,
} from "./conversationDom.ts";
import { selectors as s } from "./whatsappSelectors.ts";

function current(route: Route) {
  const next = inspect();
  if (!next || !("chat" in next) || !sameConversation(route, next))
    throw Error("Conversation changed");
  return next;
}
function editor(route: Route) {
  const fields = route.footer.querySelectorAll<HTMLElement>(s.composer);
  if (fields.length !== 1) throw Error("Missing composer");
  return fields[0]!;
}
function draft(node: HTMLElement) {
  return (node.textContent ?? "").replaceAll("\u200b", "");
}
async function until(timeout: number, check: () => boolean) {
  const end = performance.now() + timeout;
  do {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  } while (performance.now() < end);
  throw Error("No acknowledgment");
}

export async function deliver(route: Route, wire: string) {
  if (!/^SC1\.[A-Za-z0-9_.~+\/=-]+$/.test(wire) || wire.length > 44100)
    throw Error("Invalid frame");
  const echoed = () =>
    current(route).rows.some(
      (row) => row.outgoing && wireText(row.element) === wire,
    );
  if (echoed()) return "confirmed";
  const target = editor(current(route));
  if (draft(target) === "") {
    target.focus({ preventScroll: true });
    if (editor(current(route)) !== target || draft(target) !== "")
      throw Error("Composer changed");
    try {
      document.execCommand("insertText", false, wire);
    } finally {
      // Do not leave the native editor focused while waiting for React.
      target.blur();
    }
  }
  await until(1800, () => {
    const next = current(route);
    if (editor(next) !== target || draft(target) !== wire)
      throw Error("Draft mismatch");
    const buttons = new Set(
      Array.from(next.footer.querySelectorAll(s.send), (node) =>
        node.closest<HTMLElement>(s.button),
      ),
    );
    if (buttons.size !== 1) return false;
    const [send] = buttons;
    if (!send || !next.footer.contains(send)) return false;
    send.click();
    return true;
  });
  try {
    await until(5500, echoed);
    return "confirmed";
  } catch {
    // A click can succeed even when the message is virtualized or collapsed.
    return "unconfirmed";
  }
}
