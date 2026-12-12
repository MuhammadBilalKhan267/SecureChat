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
  return fields.length === 1 ? fields[0] : undefined;
}
function draft(node: HTMLElement) {
  if (node.querySelector(s.embeddedDraft)) return null;
  return node.textContent.replace(/[\u200b\ufeff]/g, "");
}

function sendButton(footer: HTMLElement) {
  const buttons = new Set<HTMLElement>();
  for (const match of footer.querySelectorAll(s.send)) {
    const button = match.closest<HTMLElement>(s.button);
    if (
      button &&
      footer.contains(button) &&
      !button.closest(s.unavailable) &&
      button.checkVisibility()
    )
      buttons.add(button);
  }
  return buttons.size === 1 ? [...buttons][0] : undefined;
}

function insert(target: HTMLElement, wire: string, paste: boolean) {
  // Give Lexical the text through its own editor pipeline. This event never
  // reads or replaces the system clipboard.
  document.getSelection()?.collapse(target, 0);
  if (paste) {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", wire);
    target.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  } else {
    document.execCommand("insertText", false, wire);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 60));

export type DeliveryOutcome =
  "confirmed" | "unconfirmed" | "blocked" | "editor" | "draft" | "button";

export async function deliver(
  route: Route,
  wire: string,
): Promise<DeliveryOutcome> {
  if (!/^SC1\.[A-Za-z0-9_.~+\/=-]+$/.test(wire) || wire.length > 44100)
    throw Error("Invalid frame");
  const echoed = (next: Route) =>
    next.rows
      .slice(-160)
      .reverse()
      .some((row) => row.outgoing && wireText(row.element) === wire);
  const deadline = performance.now() + 4500;
  let nextInsert = 0;
  let attempts = 0;
  let focused: HTMLElement | undefined;
  let stable: HTMLElement | undefined;
  let blocked: DeliveryOutcome = "editor";
  let clicked = false;
  try {
    // Reacquire the editor on every poll. A previous frame may have been
    // echoed before its draft cleared, or React may replace the textbox.
    while (performance.now() < deadline) {
      const next = current(route);
      if (echoed(next)) return "confirmed";
      const target = editor(next);
      const value = target && draft(target);
      if (target && value === wire) {
        const send = sendButton(next.footer);
        if (stable === target && send) {
          send.click();
          clicked = true;
          break;
        }
        stable = target;
        blocked = "button";
      } else {
        stable = undefined;
        blocked = target && value !== "" ? "draft" : "editor";
        if (
          target &&
          value === "" &&
          performance.now() >= nextInsert &&
          attempts < 3
        ) {
          target.focus({ preventScroll: true });
          focused = target;
          if (
            document.activeElement === target &&
            editor(current(route)) === target &&
            draft(target) === ""
          ) {
            insert(target, wire, attempts === 0 && target.matches(s.lexical));
            nextInsert = performance.now() + 500 * ++attempts;
          }
        }
      }
      await tick();
    }
  } finally {
    focused?.blur();
  }
  if (!clicked) return blocked;
  const echoDeadline = performance.now() + 5500;
  try {
    do {
      if (echoed(current(route))) return "confirmed";
      await tick();
    } while (performance.now() < echoDeadline);
  } catch {
    // A click can succeed even when the message is virtualized or collapsed.
  }
  return "unconfirmed";
}
