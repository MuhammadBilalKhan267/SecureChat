import { buildId, matchesBuild, reloadNotice } from "../build.ts";
import {
  inspect,
  compareRoute,
  transportRows,
  type Route,
} from "./conversationDom.ts";
import { constrainDraft, deliver, type Verification } from "./composerDom.ts";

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
  let release: (() => void) | undefined;
  function restoreEditor() {
    release?.();
    release = undefined;
  }
  let approval:
    { seq: number; resolve: (anchors?: string[]) => void } | undefined;
  let connected = false;
  const readyTimer = setTimeout(() => {
    if (mode === "hidden") statusNotice(route.root, reloadNotice);
  }, 8000);
  // The native editor stays mounted behind the secure conversation. Prevent
  // trusted user input from reaching it, including during a send or a retry.
  function preventNativeInput(event: Event) {
    if (
      (mode !== "panel" && !busy) ||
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
    route = next;
    if (frame.inert) {
      frame.inert = false;
      frame.style.visibility = "";
    }
    layout();
    if (!connected) return;
    const { rows, sent } = transportRows(next);
    const anchors = next.opaque
      ? next.rows.slice(-160).map((row) => row.id)
      : [];
    const fingerprint = JSON.stringify([anchors, rows, sent]);
    if (previous !== fingerprint) {
      previous = fingerprint;
      port1.postMessage({ rows, anchors, sent });
    }
  }
  // The port delivers earlier snapshots before this request. The controller
  // checks their overlap and the final candidate under the outbox lock.
  function verifyDraft(seq: number): Promise<Verification> {
    const candidate = inspect();
    if (
      listeners.signal.aborted ||
      compareRoute(route, candidate) === "changed"
    )
      return Promise.resolve("changed");
    if (!candidate || !("chat" in candidate)) return Promise.resolve("render");
    const ids = candidate.opaque
      ? candidate.rows.slice(-160).map((row) => row.id)
      : [];
    return new Promise<Verification>((resolve) => {
      const timeout = setTimeout(() => {
        approval = undefined;
        resolve("timeout");
      }, 2500);
      approval = {
        seq,
        resolve(anchors) {
          clearTimeout(timeout);
          approval = undefined;
          if (!anchors || listeners.signal.aborted) {
            resolve("conflict");
            return;
          }
          const live = inspect();
          const comparison = compareRoute(candidate, live);
          if (
            !live ||
            !("chat" in live) ||
            comparison !== "same" ||
            (live.opaque &&
              (anchors.length !== Math.min(160, live.rows.length) ||
                live.rows.slice(-160).some((row, i) => row.id !== anchors[i])))
          ) {
            resolve(comparison === "changed" ? "changed" : "render");
            return;
          }
          // An abrupt jump to a previously saved window need not overlap
          // the last rendered row. The vault verified this exact replacement.
          route = live;
          resolve(live);
        },
      };
      port1.postMessage({ prepared: seq, ids });
    });
  }
  port1.onmessage = async ({ data }) => {
    if (approval && data.ready === approval.seq) {
      approval.resolve(data.allowed ? data.anchors : undefined);
      return;
    }
    if (data.mode === "panel" || data.mode === "bar") {
      clearTimeout(readyTimer);
      notice.remove();
      mode = data.mode;
      if (mode === "bar" && !busy) restoreEditor();
      if (mode === "panel" && route.footer.contains(document.activeElement))
        frame.focus();
      layout();
    } else if (typeof data.wire === "string" && !busy) {
      busy = true;
      try {
        const outcome = await deliver(
          route,
          data.wire,
          listeners.signal,
          () => verifyDraft(data.seq),
          () => {
            release ??= constrainDraft(route.footer);
          },
        );
        if (outcome !== "button" && outcome !== "render") restoreEditor();
        port1.postMessage({ ack: data.seq, outcome });
      } catch {
        restoreEditor();
        port1.postMessage({ ack: data.seq, outcome: "unconfirmed" });
      } finally {
        busy = false;
        if (frame.inert) refresh();
      }
    }
  };
  frame.addEventListener(
    "load",
    async () => {
      const token = crypto.randomUUID();
      let registered = false;
      try {
        const worker = await chrome.runtime.sendMessage({
          type: "register",
          token,
          build: buildId,
        });
        registered = matchesBuild(worker);
      } catch {
        // Reloading the extension can invalidate an already injected script.
      }
      if (!frame.isConnected) return;
      if (!registered) {
        clearTimeout(readyTimer);
        statusNotice(route.root, reloadNotice);
        return;
      }
      frame.contentWindow?.postMessage(
        { token, chat: route.chat, opaque: route.opaque },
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
    get route() {
      return route;
    },
    suspendDuringRender() {
      if (!busy || !route.header.isConnected || !route.footer.isConnected)
        return false;
      // Hide the old conversation until a complete scan verifies it again.
      frame.inert = true;
      frame.style.visibility = "hidden";
      return true;
    },
    sync,
    dispose() {
      clearTimeout(readyTimer);
      notice.remove();
      listeners.abort();
      restoreEditor();
      approval?.resolve();
      resize.disconnect();
      port1.close();
      frame.remove();
    },
  };
}

const notice = document.createElement("div");
notice.setAttribute("role", "status");
notice.style.cssText =
  "position:fixed;z-index:1000;padding:9px 14px;font:14px/20px system-ui;color:white;background:#394b50;border-radius:6px;pointer-events:none;box-sizing:border-box";
function statusNotice(root: HTMLElement, reason: string) {
  const rect = root.getBoundingClientRect();
  notice.style.maxWidth = Math.max(0, rect.width - 24) + "px";
  notice.style.right = Math.max(12, innerWidth - rect.right + 12) + "px";
  notice.style.bottom = Math.max(12, innerHeight - rect.bottom + 86) + "px";
  const message = "SecureChat: " + reason;
  if (notice.textContent !== message) notice.textContent = message;
  if (!notice.isConnected) document.body.append(notice);
}
let mounted: ReturnType<typeof mount> | undefined;
function scan() {
  const route = inspect();
  if (mounted) {
    const status = compareRoute(mounted.route, route);
    if (status === "unverified" && mounted.suspendDuringRender()) return;
    if (status !== "same") {
      mounted.dispose();
      mounted = undefined;
    }
  }
  if (!route) {
    notice.remove();
    return;
  }
  if ("reason" in route) {
    statusNotice(route.root, route.reason);
    return;
  }
  if (!mounted) {
    notice.remove();
    mounted = mount(route);
  }
  mounted.sync(route);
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
  attributeFilter: [
    "data-id",
    "data-testid",
    "data-icon",
    "aria-label",
    "title",
  ],
});
window.addEventListener("storage", refresh);
window.addEventListener("resize", refresh);
scan();
