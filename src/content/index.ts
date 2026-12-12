import { active, inbox, type Route } from "./conversationDom.ts";
import { deliver } from "./composerDom.ts";

function mount(route: Route) {
  const frame = document.createElement("iframe");
  frame.title = "SecureChat";
  frame.src = chrome.runtime.getURL("chat.html");
  frame.style.cssText =
    "position:fixed;z-index:1000;border:0;color-scheme:normal;background:transparent;display:none";
  const { port1, port2 } = new MessageChannel();
  let mode: "bar" | "panel" | "hidden" = "hidden";
  let previous = "";
  let busy = false;
  let connected = false;
  // The native editor stays mounted behind the secure conversation. Prevent
  // trusted user input from reaching it, including during a send or a retry.
  function preventNativeInput(event: Event) {
    if (
      mode !== "panel" ||
      !event.isTrusted ||
      !(event.target instanceof Node) ||
      !route.footer.contains(event.target)
    )
      return;
    if (event instanceof KeyboardEvent && event.key === "Tab") return;
    if (
      event instanceof InputEvent &&
      busy &&
      event.inputType === "insertText" &&
      event.data?.startsWith("SC1.")
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const listeners = new AbortController();
  for (const type of [
    "keydown",
    "beforeinput",
    "paste",
    "drop",
    "compositionstart",
  ]) {
    window.addEventListener(type, preventNativeInput, {
      capture: true,
      signal: listeners.signal,
    });
  }
  function layout() {
    const rect = route.root.getBoundingClientRect();
    const top = route.header.getBoundingClientRect().bottom;
    const height = rect.bottom - top;
    const panel = mode === "panel";
    const width = panel ? rect.width : Math.min(248, rect.width - 16);
    Object.assign(frame.style, {
      display:
        mode !== "hidden" && height > 110 && rect.width >= 240
          ? "block"
          : "none",
      left: (panel ? rect.x : rect.right - width - 8) + "px",
      width: width + "px",
      top: (panel ? top : route.footer.getBoundingClientRect().top - 54) + "px",
      height: (panel ? height : 50) + "px",
    });
  }
  function sync(next: Route) {
    layout();
    if (!connected) return;
    const rows = inbox(next);
    const fingerprint = rows
      .map((row) => row.id + ":" + row.wire.length)
      .join("|");
    if (previous !== fingerprint) {
      previous = fingerprint;
      port1.postMessage({ rows });
    }
  }
  port1.onmessage = async ({ data }) => {
    if (data.mode === "panel" || data.mode === "bar") {
      mode = data.mode;
      if (mode === "panel" && route.footer.contains(document.activeElement))
        frame.focus();
      layout();
    } else if (typeof data.wire === "string" && !busy) {
      busy = true;
      try {
        await deliver(route, data.wire);
        port1.postMessage({ ack: data.seq, ok: true });
      } catch {
        port1.postMessage({ ack: data.seq, ok: false });
      } finally {
        busy = false;
      }
    }
  };
  frame.addEventListener(
    "load",
    async () => {
      const token = crypto.randomUUID();
      if (
        !(await chrome.runtime.sendMessage({ type: "register", token })) ||
        !frame.isConnected
      )
        return;
      frame.contentWindow?.postMessage(
        { token, chat: route.chat },
        new URL(frame.src).origin,
        [port2],
      );
      connected = true;
      previous = "initial";
      sync(route);
    },
    { once: true },
  );
  document.body.append(frame);
  const resize = new ResizeObserver(layout);
  resize.observe(route.root);
  resize.observe(route.footer);
  return {
    route,
    sync,
    dispose() {
      listeners.abort();
      resize.disconnect();
      port1.close();
      frame.remove();
    },
  };
}

let mounted: ReturnType<typeof mount> | undefined;
function scan() {
  const route = active();
  if (
    mounted &&
    (!route ||
      mounted.route.root !== route.root ||
      mounted.route.footer !== route.footer ||
      mounted.route.header !== route.header ||
      mounted.route.chat.address !== route.chat.address ||
      mounted.route.chat.title !== route.chat.title)
  ) {
    mounted.dispose();
    mounted = undefined;
  }
  if (route) {
    mounted ??= mount(route);
    mounted.sync(route);
  }
}
let scheduled = false;
function refresh() {
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  }
}
new MutationObserver(refresh).observe(document.body, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["data-id", "title"],
});
window.addEventListener("storage", refresh);
window.addEventListener("resize", refresh);
scan();
