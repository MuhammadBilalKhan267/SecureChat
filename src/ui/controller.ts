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
import { bindRows, RouteConflict, transact } from "../storage/vault.ts";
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
  unavailable: (message: string) => void,
) {
  let chat = initialChat;
  let boundAddress: string | undefined;
  let snapshot: { anchors: string[]; rows: Row[]; sent: string[] } | undefined;
  const windows: string[][] = [];
  let sequence = 0;
  // Keep transient rows until their ID windows have passed route validation.
  let captured = inbox();
  let remember = inbox();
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
  let authorize: ((ids: string[]) => Promise<void>) | undefined;
  function send(
    wire: string,
    verifyRows: (scope: string, ids: string[]) => Promise<void>,
  ) {
    const seq = ++sequence;
    return new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => pending?.("unconfirmed"), 20000);
      pending = (ok) => {
        clearTimeout(timer);
        pending = undefined;
        authorize = undefined;
        resolve(ok);
      };
      authorize = async (anchors) => {
        let allowed = true;
        try {
          if (opaque) {
            const updates = windows.splice(0);
            updates.push(anchors);
            for (const ids of updates)
              await verifyRows(initialChat.address, ids);
          }
        } catch {
          allowed = false;
          captured = inbox();
        }
        if (seq === sequence && pending)
          port.postMessage({ ready: seq, allowed, anchors });
      };
      port.postMessage({ wire, seq });
    });
  }
  port.onmessage = ({ data }) => {
    if (data.prepared === sequence && authorize) {
      void authorize(data.ids);
    } else if (data.ack === sequence && pending) pending(data.outcome);
    else if (Array.isArray(data.rows)) {
      // Keep the intervening IDs even when packet processing is coalesced.
      // Dropping a bridge can turn A -> A+B -> B into an apparent chat switch.
      if (
        opaque &&
        (!snapshot ||
          snapshot.anchors.length !== data.anchors.length ||
          snapshot.anchors.some((id, i) => id !== data.anchors[i]))
      ) {
        windows.push(data.anchors);
        if (windows.length > 32) {
          windows.shift();
          captured = inbox();
        }
      }
      captured(data.rows);
      snapshot = data;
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
    if (!snapshot) return false;
    const page = snapshot;
    let batch = captured([]);
    captured = inbox();
    let applied = false;
    try {
      if (opaque) {
        try {
          const updates = windows.splice(0);
          if (!updates.length) updates.push(page.anchors);
          for (const ids of updates) {
            const address = await bindRows(
              initialChat.address,
              ids,
              boundAddress,
            );
            if (boundAddress && boundAddress !== address) {
              remember = inbox();
              batch = [];
            }
            boundAddress = address;
            chat = { ...initialChat, address };
          }
        } catch (cause) {
          // Do not retain unbound frames or latch a transient lookup failure.
          remember = inbox();
          current = undefined;
          unavailable(
            cause instanceof RouteConflict
              ? "Load recent messages"
              : "Can't open saved chats. Refresh the tab.",
          );
          return false;
        }
      }
      const rows = remember(batch.length ? batch : page.rows);
      const sent = new Set(page.sent);
      await transact(
        chat.address,
        initial,
        async (state, profile, save, verifyRows) => {
          const persist = async () => {
            await save();
            channel.postMessage(chat.address);
          };
          const flush = async () => {
            while (state.outbox.length) {
              outcome = await send(state.outbox[0]!, verifyRows);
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
              actual.chat.address !== expected.chat.address ||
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
                    "Couldn't open a message. Scroll back in WhatsApp to load earlier messages.";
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
        },
      );
    } catch {
      error = "SecureChat couldn't finish. Check WhatsApp before trying again.";
      if (!displayed) {
        unavailable("Refresh the tab to reopen SecureChat.");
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
