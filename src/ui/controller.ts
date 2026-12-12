import {
  act,
  canReceive,
  initial,
  receive,
  view,
  type Chat,
  type Command,
  type View,
} from "../protocol/conversation.ts";
import { assemble, inbox, type Row } from "../protocol/transport.ts";
import { bindRows, transact } from "../storage/vault.ts";
import type { DeliveryOutcome as Outcome } from "../content/composerDom.ts";

export type Action = Command | { type: "retry" };
export type Screen = {
  model: View;
  error: string;
  busy: boolean;
  outcome: Outcome;
};
export function controller(
  initialChat: Chat,
  port: MessagePort,
  render: (screen: Screen) => void,
  opaque: boolean,
) {
  let chat = initialChat;
  let boundAddress: string | undefined;
  let anchors: string[] = [];
  let blocked = false;
  let sequence = 0;
  let rows: Row[] = [];
  const remember = inbox();
  let sent = new Set<string>();
  let pending: ((result: Outcome) => void) | undefined;
  let outcome: Outcome = "unconfirmed";
  let busy = false;
  let scheduled = false;
  let queue = Promise.resolve();
  let current: View | undefined;
  let error = "";
  let displayed = false;
  const channel = new BroadcastChannel("sc-state");
  channel.onmessage = (event) => {
    if (event.data === chat.address) schedule();
  };
  function show() {
    if (current) render({ model: current, busy, error, outcome });
  }
  function send(wire: string) {
    return new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => pending?.("unconfirmed"), 12000);
      pending = (ok) => {
        clearTimeout(timer);
        pending = undefined;
        resolve(ok);
      };
      port.postMessage({ wire, seq: ++sequence });
    });
  }
  port.onmessage = ({ data }) => {
    if (data.ack === sequence && pending) pending(data.outcome);
    else if (Array.isArray(data.rows)) {
      rows = remember(data.rows);
      sent = new Set(data.sent);
      anchors = data.anchors;
      schedule();
    }
  };
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queue = queue.then(async () => {
      scheduled = false;
      await refresh();
    });
  }
  async function refresh(command?: Action, expected?: View) {
    if (blocked) return false;
    let applied = false;
    try {
      if (opaque) {
        try {
          boundAddress = await bindRows(
            initialChat.address,
            anchors,
            boundAddress,
          );
          chat = { ...initialChat, address: boundAddress };
        } catch {
          blocked = true;
          port.postMessage({ mode: "bar" });
          const alert = document.createElement("p");
          alert.className = "banner";
          alert.textContent = "SecureChat: check chat IDs";
          document.querySelector("main")?.replaceChildren(alert);
          current = undefined;
          return false;
        }
      }
      await transact(chat.address, initial, async (state, profile, save) => {
        const persist = async () => {
          await save();
          channel.postMessage(chat.address);
        };
        const flush = async () => {
          while (state.outbox.length) {
            outcome = await send(state.outbox[0]!);
            if (outcome !== "confirmed") return;
            state.outbox.shift();
            await persist();
          }
        };
        // The DOM echo can arrive after the send timeout or after a reload.
        // Only an exact echo can release the next, unsent part. A scan with
        // no progress must never resubmit a frame with an unknown outcome.
        if (state.outbox.length && sent.has(state.outbox[0]!)) {
          while (state.outbox.length && sent.has(state.outbox[0]!))
            state.outbox.shift();
          await persist();
          if (!command) await flush();
        }
        if (command) {
          const actual = view(state, profile, chat);
          if (
            !expected ||
            actual.stage !== expected.stage ||
            actual.waiting !== expected.waiting ||
            actual.room !== expected.room ||
            actual.epoch !== expected.epoch ||
            (actual.stage !== "idle" && actual.self !== expected.self)
          ) {
            current = actual;
            error = "The chat changed. Check the members and try again.";
            return;
          }
          if (command.type !== "retry") {
            await act(state, profile, chat, command, Date.now());
            await persist();
          }
          applied = true;
          await flush();
        }
        if (rows.length) {
          const packets = assemble(rows);
          let changed = false;
          // A complete Welcome can arrive after data in an earlier scan.
          // Process outstanding setup before considering those messages.
          if (state.stage.kind === "joining") {
            packets.sort(
              (a, b) =>
                Number(a.packet.type === "data") -
                Number(b.packet.type === "data"),
            );
          }
          for (const packet of packets) {
            if (
              state.seen.includes(packet.id) ||
              !canReceive(state, packet.packet)
            )
              continue;
            const previousHead = state.outbox[0];
            // Never continue from partially mutated state on a malformed packet.
            const next = structuredClone(state);
            const draft = { id: profile.id, pins: { ...profile.pins } };
            try {
              await receive(next, draft, chat, packet, Date.now());
              Object.assign(state, next);
              profile.pins = draft.pins;
            } catch {
              if (
                packet.packet.type === "data" ||
                packet.packet.type === "change" ||
                packet.packet.type === "welcome"
              ) {
                error =
                  "A message could not be opened. Check for missing updates.";
                continue;
              }
            }
            state.seen = [...state.seen, packet.id].slice(-512);
            changed = true;
            if (state.outbox.length && previousHead !== state.outbox[0]) {
              await persist();
              changed = false;
              await flush();
            }
          }
          if (changed) await persist();
        }
        current = view(state, profile, chat);
        displayed = true;
      });
    } catch {
      error =
        "SecureChat could not complete this action. Nothing was sent in plain text.";
      if (!displayed) {
        port.postMessage({ mode: "bar" });
        const alert = document.createElement("p");
        alert.className = "banner";
        alert.textContent = "SecureChat unavailable";
        document.querySelector("main")?.replaceChildren(alert);
      }
    } finally {
      if (command) busy = false;
      show();
    }
    return applied;
  }
  return async (cmd: Action) => {
    if (busy || !current) return false;
    const expected = current;
    busy = true;
    error = "";
    show();
    const result = queue.then(() => refresh(cmd, expected));
    queue = result.then(() => {});
    return result;
  };
}
