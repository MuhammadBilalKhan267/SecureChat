import {
  act,
  initial,
  receive,
  view,
  type Chat,
  type Command,
  type View,
} from "../protocol/conversation.ts";
import { assemble, type Row } from "../protocol/transport.ts";
import { transact } from "../storage/vault.ts";

export type Action = Command | { type: "retry" };
export type Screen = { model: View; error: string; busy: boolean };
export function controller(
  chat: Chat,
  port: MessagePort,
  render: (screen: Screen) => void,
) {
  let sequence = 0;
  let rows: Row[] = [];
  let pending: ((success: boolean) => void) | undefined;
  let active = false,
    dirty = false;
  let current: View | undefined;
  let error = "";
  let displayed = false;
  const channel = new BroadcastChannel("sc-state");
  channel.onmessage = (event) => {
    if (event.data === chat.address) void refresh();
  };
  function show() {
    if (current) render({ model: current, busy: active, error });
  }
  function send(wire: string) {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => pending?.(false), 9000);
      pending = (ok) => {
        clearTimeout(timer);
        pending = undefined;
        resolve(ok);
      };
      port.postMessage({ wire, seq: ++sequence });
    });
  }
  port.onmessage = ({ data }) => {
    if (data.ack === sequence && pending) pending(data.ok === true);
    else if (Array.isArray(data.rows)) {
      rows = data.rows;
      void refresh();
    }
  };
  async function refresh(command?: Action) {
    if (active) {
      if (!command) dirty = true;
      return;
    }
    active = true;
    if (command) {
      error = "";
      show();
    }
    try {
      await transact(chat.address, initial, async (state, profile, save) => {
        const persist = async () => {
          await save();
          channel.postMessage(chat.address);
        };
        const flush = async () => {
          while (state.outbox.length) {
            if (!(await send(state.outbox[0]!))) return;
            state.outbox.shift();
            await persist();
          }
        };
        if (command) {
          if (command.type !== "retry") {
            await act(state, profile, chat, command, Date.now());
            await persist();
          }
          await flush();
        }
        if (!state.outbox.length) {
          const packets = assemble(rows);
          let changed = false;
          for (const packet of packets) {
            if (state.seen.includes(packet.id)) continue;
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
                packet.packet.type === "change"
              ) {
                error =
                  "A message could not be opened. Check for missing updates.";
                continue;
              }
            }
            state.seen = [...state.seen, packet.id].slice(-512);
            changed = true;
            if (state.outbox.length) {
              await persist();
              changed = false;
              await flush();
              if (state.outbox.length) break;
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
      active = false;
      show();
      if (dirty) {
        dirty = false;
        void refresh();
      }
    }
  }
  return (cmd: Action) => refresh(cmd);
}
