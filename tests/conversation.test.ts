import test from "node:test";
import assert from "node:assert/strict";
import {
  act,
  initial,
  receive,
  view,
  type Chat,
  type Command,
} from "../src/protocol/conversation.ts";
import { identity } from "../src/protocol/session.ts";
import { assemble, frames, type Row } from "../src/protocol/transport.ts";
import { b64 } from "../src/protocol/codec.ts";

function fixture(mode: Chat["mode"]) {
  const chat = { mode, address: "fixture", title: "Discussion" };
  const now = Date.now();
  return async (label: string) => {
    const state = initial();
    const profile = { id: await identity(), pins: {} };
    return {
      profile,
      state,
      view: () => view(state, profile, chat),
      act: (cmd: Command) => act(state, profile, chat, cmd, now),
      take: () =>
        state.outbox
          .splice(0)
          .map((wire) => ({
            id: crypto.randomUUID(),
            author: label,
            label,
            wire,
          })),
      async deliver(rows: Row[]) {
        const messages = assemble(rows);
        assert.ok(messages.length > 0);
        for (const entry of messages)
          await receive(state, profile, chat, entry, now);
      },
    };
  };
}

test("one acceptance opens a chat, a changed peer instead requires an explicit decision", async () => {
  const client = fixture("direct");
  const a = await client("Alice"),
    b = await client("Bob");
  await a.act({ type: "start" });
  const invite = a.take();
  const packet = assemble(invite)[0]!.packet;
  assert.equal(packet.type, "invite");
  const altered = frames({ ...packet, created: packet.created - 1 });
  await assert.rejects(b.deliver([{ ...invite[0]!, wire: altered[0]! }]));
  await b.deliver(invite);
  await b.act({ type: "accept" });
  await a.deliver(b.take());
  await b.deliver(a.take());
  assert.equal(b.view().members.length, 2);
  await b.act({ type: "send", content: { text: "private hello" } });
  const secret = b.take();
  assert.ok(!secret[0]!.wire.includes("private hello"));
  await a.deliver(secret);
  assert.equal(a.view().entries[0]?.content.text, "private hello");
  await a.act({ type: "close" });
  await a.act({ type: "start" });
  const replacement = await client("Bob");
  await replacement.deliver(a.take());
  await replacement.act({ type: "accept" });
  await a.deliver(replacement.take());
  assert.equal(a.view().requests[0]?.changed, true);
  assert.equal(a.view().members.length, 1);
  assert.deepEqual(a.take(), []);
});

test("a group invitation admits only approved requests and preserves the creator as sole coordinator", async () => {
  const client = fixture("group");
  const a = await client("Alice"),
    b = await client("Bob"),
    c = await client("Carol");
  await a.act({ type: "start" });
  const invite = a.take();
  for (const peer of [b, c]) {
    await peer.deliver(invite);
    await peer.act({ type: "accept" });
    await a.deliver(peer.take());
    assert.equal(a.view().requests[0]?.label, peer === b ? "Bob" : "Carol");
    assert.deepEqual(a.take(), []);
    await a.act({ type: "approve", key: peer.view().self });
    const commit = a.take();
    await peer.deliver(commit);
    if (peer === c) await b.deliver(commit);
  }
  await assert.rejects(c.act({ type: "remove", key: b.view().self }));
  await a.act({ type: "remove", key: b.view().self });
  const drop = a.take();
  await b.deliver(drop);
  await c.deliver(drop);
  assert.equal(b.view().stage, "removed");
  assert.deepEqual(c.view().members, a.view().members);
});

test("multipart frames tolerate reordering and duplicates, reject gaps, mixed senders and corruption", () => {
  const room = b64(new Uint8Array(32));
  const packet = {
    type: "data" as const,
    room,
    packet: b64(crypto.getRandomValues(new Uint8Array(64000))),
  };
  const rows = frames(packet).map((wire) => ({
    wire,
    id: crypto.randomUUID(),
    author: "a",
    label: "A",
  }));
  const [first, ...rest] = rows;
  assert.ok(first && rest.length);
  assert.deepEqual(assemble(rest), []);
  assert.deepEqual(assemble([...rest, { ...first, author: "b" }]), []);
  assert.deepEqual(
    assemble([...rest, { ...first, wire: first.wire.slice(0, -1) + "!" }]),
    [],
  );
  assert.deepEqual(
    assemble([...rest.reverse(), first, first]).map((item) => item.packet),
    [packet],
  );
});
