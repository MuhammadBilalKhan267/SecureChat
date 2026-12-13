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
  const controls = footer.querySelectorAll(s.send);
  if (!controls.length) return "missing";
  for (const match of controls) {
    const button = match.closest(s.button);
    if (
      button instanceof HTMLElement &&
      footer.contains(button) &&
      !button.closest(s.unavailable) &&
      button.checkVisibility()
    )
      buttons.add(button);
  }
  return buttons.size === 1 ? [...buttons][0]! : "unavailable";
}

function enter(target: HTMLElement) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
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

// A single encrypted frame can wrap to hundreds of lines. Keep the native
// footer at its resting size so WhatsApp does not evict the rows we verify.
// Scope the rule to this footer, including replacement Lexical textboxes.
export function constrainDraft(footer: HTMLElement) {
  const mark = "data-sc-draft-" + crypto.randomUUID();
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`[${mark}] ${s.composer} {
    min-inline-size: 0 !important;
    max-block-size: 1lh !important;
    overflow: hidden !important;
  }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  footer.setAttribute(mark, "");
  return () => {
    footer.removeAttribute(mark);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (item) => item !== sheet,
    );
  };
}

export type Verification =
  Route | "render" | "changed" | "conflict" | "timeout";

export type DeliveryOutcome =
  | "confirmed"
  | "unconfirmed"
  | Exclude<Verification, Route>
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
  verifyDraft: () => Promise<Verification>,
  holdLayout: () => void,
): Promise<DeliveryOutcome> {
  if (!/^SC1\.[A-Za-z0-9_.~+\/=-]+$/.test(wire) || wire.length > 44100)
    return "invalid";
  const echoed = (next: Route) =>
    next.rows
      .slice(-160)
      .reverse()
      .some((row) => row.outgoing && visiblePayload(row.element) === wire);
  const deadline = performance.now() + 9000;
  let filled = false;
  let nextInsert = 0;
  let attempts = 0;
  let focused: HTMLElement | undefined;
  let stable: HTMLElement | undefined;
  let stableSince = 0;
  let blocked: DeliveryOutcome = "editor";
  let submitted = false;
  try {
    while (!signal.aborted && performance.now() < deadline) {
      blocked = "read";
      const next = current(route);
      if (next === "changed") return "changed";
      if (next !== "unverified" && echoed(next)) return "confirmed";
      const target = editor(route);
      const value = target && draft(target);

      if (target && value === wire) {
        // From this point on a render may replace the editor or temporarily
        // hide the header, but it must never cause a second insertion.
        filled = true;
        if (next !== "unverified") holdLayout();
        if (stable !== target) {
          stable = target;
          stableSince = performance.now();
          blocked = "button";
          await tick();
          continue;
        }
        // Reacquire replaced editors before submission. Blurring a focused
        // editor here can save the draft and disable the native Send action.
        const needsFocus = document.activeElement !== target;
        const control = sendButton(route.footer);
        const keyboard =
          control === "missing" &&
          target.matches(s.lexical) &&
          performance.now() - stableSince >= 1200;
        const wake = needsFocus && performance.now() - stableSince >= 600;
        if (!wake && !(control instanceof HTMLElement) && !keyboard) {
          blocked = "button";
          await tick();
          continue;
        }
        blocked = "render";
        const verified = await verifyDraft();
        if (signal.aborted || performance.now() >= deadline) return blocked;
        if (typeof verified === "string") {
          if (verified !== "render") return verified;
          await tick();
          continue;
        }
        const live = current(verified);
        if (live === "changed") return "changed";
        if (live === "unverified") {
          await tick();
          continue;
        }
        route = live;
        if (echoed(live)) return "confirmed";
        if (editor(live) !== target || draft(target) !== wire) {
          stable = undefined;
          await tick();
          continue;
        }
        if (target.closest(s.unavailable) || !target.checkVisibility()) {
          blocked = "editor";
        } else if (document.activeElement !== target) {
          blocked = "editor";
          focused = target;
          target.focus({ preventScroll: true });
          // Focus can synchronously change the chat. Revalidate after it.
        } else {
          blocked = "button";
          const button = sendButton(live.footer);
          if (button instanceof HTMLElement) {
            submitted = true;
            button.click();
            break;
          }
          if (button === "missing" && keyboard) {
            submitted = true;
            enter(target);
            break;
          }
        }
      } else {
        stable = undefined;
        blocked =
          next === "unverified"
            ? "render"
            : target && value !== ""
              ? "draft"
              : attempts
                ? "insert"
                : "editor";
        // A previous send's echo can precede WhatsApp clearing its draft.
        if (blocked === "draft" && performance.now() >= deadline - 4500)
          return blocked;
        if (
          next !== "unverified" &&
          target &&
          value === "" &&
          !filled &&
          performance.now() >= nextInsert &&
          attempts < 3
        ) {
          holdLayout();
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
              // Inspect the editor again before trying plain-text insertion.
              if (attempts === 3) return "insert";
            }
          }
        }
      }
      await tick();
    }
    if (!submitted) return blocked;
  } catch {
    return submitted ? "unconfirmed" : blocked;
  } finally {
    focused?.blur();
  }
  const echoDeadline = performance.now() + 5500;
  try {
    do {
      if (signal.aborted) break;
      const next = current(route);
      if (next === "changed") break;
      if (next !== "unverified" && echoed(next)) {
        // React can render the outgoing row before clearing the old draft.
        // Do not expand the footer again while those bytes are still there.
        const settle = Math.min(echoDeadline, performance.now() + 600);
        while (!signal.aborted && performance.now() < settle) {
          const field = editor(next);
          if (!field || draft(field) !== wire) break;
          await tick();
        }
        return "confirmed";
      }
      await tick();
    } while (performance.now() < echoDeadline);
  } catch {
    // A click can succeed even when the message is virtualized or collapsed.
  }
  return "unconfirmed";
}
