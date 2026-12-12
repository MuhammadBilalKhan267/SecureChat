import {
  inspect,
  compareRoute,
  visiblePayload,
  type Route,
} from "./conversationDom.ts";
import { selectors as s } from "./whatsappSelectors.ts";

function current(route: Route) {
  const next = inspect();
  const status = compareRoute(route, next);
  if (status !== "same") return status;
  return next && "chat" in next ? next : "unverified";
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
    const button = match.closest(s.button);
    if (
      button instanceof HTMLElement &&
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
  | "confirmed"
  | "unconfirmed"
  | "route"
  | "editor"
  | "draft"
  | "button"
  | "read"
  | "insert"
  | "invalid";

export async function deliver(
  route: Route,
  wire: string,
  signal: AbortSignal,
): Promise<DeliveryOutcome> {
  if (!/^SC1\.[A-Za-z0-9_.~+\/=-]+$/.test(wire) || wire.length > 44100)
    return "invalid";
  const echoed = (next: Route) =>
    next.rows
      .slice(-160)
      .reverse()
      .some((row) => row.outgoing && visiblePayload(row.element) === wire);
  const deadline = performance.now() + 4500;
  let nextInsert = 0;
  let attempts = 0;
  let focused: HTMLElement | undefined;
  let stable: HTMLElement | undefined;
  let blocked: DeliveryOutcome = "editor";
  let send: HTMLElement | undefined;
  try {
    // Reacquire the editor on every poll. A previous frame may have been
    // echoed before its draft cleared, or React may replace the textbox.
    while (!signal.aborted && performance.now() < deadline) {
      blocked = "read";
      const next = current(route);
      if (next === "changed") return "route";
      if (next === "unverified") {
        stable = undefined;
        blocked = "route";
        await tick();
        continue;
      }
      if (echoed(next)) return "confirmed";
      blocked = "editor";
      const target = editor(next);
      const value = target && draft(target);
      if (target && value === wire) {
        blocked = "button";
        if (focused) {
          // Commit the filled draft before looking up Send. Blur can itself
          // cause a render; require the exact same bytes after it settles.
          focused.blur();
          focused = undefined;
        } else if (stable === target) {
          send = sendButton(next.footer);
          if (send) break;
        }
        stable = target;
      } else {
        stable = undefined;
        blocked =
          target && value !== "" ? "draft" : attempts ? "insert" : "editor";
        if (
          target &&
          value === "" &&
          performance.now() >= nextInsert &&
          attempts < 3
        ) {
          // Focus can synchronously invalidate the header, editor or message
          // list. Re-read the destination on the next poll before writing.
          if (focused !== target || document.activeElement !== target) {
            focused = target;
            target.focus({ preventScroll: true });
            if (document.activeElement === target)
              document.getSelection()?.collapse(target, 0);
          } else {
            blocked = "insert";
            const paste = attempts === 0 && target.matches(s.lexical);
            nextInsert = performance.now() + 500 * ++attempts;
            try {
              insert(target, wire, paste);
            } catch {
              // A refused paste can leave an empty or already-filled editor.
              // Inspect it again before attempting the plain-text fallback.
              if (attempts === 3) return "insert";
            }
          }
        }
      }
      await tick();
    }
    if (!send || signal.aborted) return blocked;
    // No path back to the preparation loop after a click, even on exception.
    send.click();
  } catch {
    return send ? "unconfirmed" : blocked;
  } finally {
    focused?.blur();
  }
  const echoDeadline = performance.now() + 5500;
  try {
    do {
      if (signal.aborted) break;
      const next = current(route);
      if (next === "changed") break;
      if (next !== "unverified" && echoed(next)) return "confirmed";
      await tick();
    } while (performance.now() < echoDeadline);
  } catch {
    // A click can succeed even when the message is virtualized or collapsed.
  }
  return "unconfirmed";
}
