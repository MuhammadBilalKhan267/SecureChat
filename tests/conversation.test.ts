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
import {
  assemble,
  frames,
  inbox,
  type Row,
} from "../src/protocol/transport.ts";
import { b64 } from "../src/protocol/codec.ts";

function fixture(mode: Chat["mode"]) {
  const chat = { mode, address: "fixture", title: "Discussion" };
  const now = Date.now();
  return async (label: string) => {
    const state = initial();
    const profile = { id: await identity(), pins: {} };
    const outgoing = () =>
      state.outbox.map((wire) => ({
        id: crypto.randomUUID(),
        author: label,
        label,
        wire,
      }));
    return {
      profile,
      state,
      view: () => view(state, profile, chat),
      act: (cmd: Command) => act(state, profile, chat, cmd, now),
      outgoing,
      take: () => {
        const rows = outgoing();
        state.outbox = [];
        return rows;
      },
      async deliver(rows: Row[]) {
        const messages = assemble(rows);
        assert.ok(messages.length > 0);
        for (const entry of messages)
          await receive(state, profile, chat, entry, now);
      },
    };
  };
}

test("crossed direct invitations converge with consent and preserve an active session", async () => {
  const client = fixture("direct");
  const a = await client("Alice"),
    b = await client("Bob");
  await a.act({ type: "start" });
  await b.act({ type: "start" });
  const left = a.outgoing(),
    right = b.outgoing();
  await a.deliver(right);
  await b.deliver(left);
  const [owner, peer] = a.view().invite ? ([b, a] as const) : ([a, b] as const);
  assert.equal(owner.view().invite, null);
  assert.ok(peer.view().invite);
  assert.equal(peer.view().pending, 0);
  assert.equal(owner.view().pending, 1);
  assert.equal(peer.view().room, owner.view().room);
  await peer.act({ type: "accept" });
  const request = peer.outgoing();
  const packet = assemble(request)[0]!.packet;
  assert.equal(packet.type, "request");
  const invalid = frames({ ...packet, request: b64(new Uint8Array(32)) });
  const pending = owner.state.outbox.slice();
  await assert.rejects(owner.deliver([{ ...request[0]!, wire: invalid[0]! }]));
  assert.deepEqual(owner.state.outbox, pending);
  await owner.deliver(request);
  const welcome = owner.take();
  assert.equal(assemble(welcome)[0]!.packet.type, "welcome");
  await peer.deliver(welcome);
  await owner.deliver(peer.take());
  assert.equal(peer.view().pending, 0);
  assert.equal(peer.view().members.length, 2);
  await peer.act({ type: "send", content: { text: "queued" } });
  const saved = peer.state.outbox.slice();
  await assert.rejects(peer.act({ type: "close" }));
  await assert.rejects(peer.deliver(left));
  assert.deepEqual(peer.state.outbox, saved);
});

test("crossed messages decrypt once without acknowledging either pending send", async () => {
  const client = fixture("direct");
  const owner = await client("Owner");
  const peer = await client("Peer");
  await owner.act({ type: "start" });
  await peer.deliver(owner.take());
  await peer.act({ type: "accept" });
  await owner.deliver(peer.take());
  await peer.deliver(owner.take());
  await owner.deliver(peer.take());

  await owner.act({ type: "send", content: { text: "left" } });
  await peer.act({ type: "send", content: { text: "right" } });
  const left = owner.outgoing();
  const right = peer.outgoing();
  await peer.deliver(left);
  await owner.deliver(right);
  await assert.rejects(owner.deliver(right));
  assert.equal(peer.view().entries.at(-1)?.content.text, "left");
  assert.equal(owner.view().entries.at(-1)?.content.text, "right");
  assert.deepEqual(
    owner.take().map((row) => row.wire),
    left.map((row) => row.wire),
  );
  await owner.act({ type: "rotate" });
  await assert.rejects(peer.deliver(owner.outgoing()));
  assert.deepEqual(
    peer.take().map((row) => row.wire),
    right.map((row) => row.wire),
  );
  await peer.deliver(owner.take());
  assert.equal(peer.view().epoch, "2");
});

test("canceling unconfirmed setup clears only the setup queue and a fresh invitation can be accepted", async () => {
  const client = fixture("direct");
  const a = await client("Alice"),
    b = await client("Bob");
  await a.act({ type: "start" });
  await b.deliver(a.take());
  await b.act({ type: "accept" });
  await b.act({ type: "close" });
  assert.equal(b.view().pending, 0);
  assert.equal(b.view().stage, "idle");
  await a.act({ type: "close" });
  await a.act({ type: "start" });
  await b.deliver(a.take());
  assert.ok(b.view().invite);
});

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
  const lost = b.take();
  assert.equal(lost.length, 1);
  assert.equal(a.view().waiting, true);
  await b.act({ type: "send", content: { text: "private hello" } });
  const secret = b.take();
  assert.ok(!secret[0]!.wire.includes("private hello"));
  await a.deliver(secret);
  assert.equal(a.view().waiting, false);
  // A late confirmation is not another chat message.
  await a.deliver(lost);
  assert.equal(a.view().entries.length, 1);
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

test("direct setup survives lost frames and locks the owner until the admitted peer proves membership", async () => {
  const client = fixture("direct");
  const a = await client("Alice"),
    b = await client("Bob");
  await a.act({ type: "start" });
  await b.deliver(a.take());
  await b.act({ type: "accept" });
  const request = assemble(b.take())[0]!.packet;
  assert.equal(request.type, "request");
  await b.act({ type: "resend" });
  const resent = b.take();
  const replacement = assemble(resent)[0]!.packet;
  assert.equal(replacement.type, "request");
  assert.equal(replacement.request, request.request);
  await a.deliver(resent);
  const welcome = a.take();
  assert.equal(welcome.length, 1);
  const original = assemble(welcome)[0]!.packet;
  assert.equal(original.type, "welcome");
  await assert.rejects(a.act({ type: "send", content: { text: "too early" } }));
  await assert.rejects(a.act({ type: "rotate" }));
  await a.act({ type: "resend" });
  const retry = a.outgoing();
  assert.equal(retry.length, 1);
  const retried = assemble(retry)[0]!.packet;
  assert.equal(retried.type, "welcome");
  assert.equal(retried.welcome, original.welcome);
  assert.notEqual(retry[0]!.wire, welcome[0]!.wire);
  await b.deliver(retry);
  const reply = b.take();
  const data = assemble(reply)[0]!.packet;
  assert.equal(data.type, "data");
  const corrupt = frames({ ...data, packet: data.packet.slice(0, -8) });
  await assert.rejects(a.deliver([{ ...reply[0]!, wire: corrupt[0]! }]));
  assert.equal(a.view().waiting, true);
  assert.equal(a.view().pending, 1);
  a.take();
  await b.deliver(welcome);
  assert.equal(b.view().pending, 0);
  await assert.rejects(b.deliver(retry));
  assert.equal(b.view().pending, 0);
  await a.act({ type: "resend" });
  await b.deliver(a.outgoing());
  assert.equal(b.view().pending, 1);
  const missing = b.outgoing();
  a.take();
  await a.act({ type: "resend" });
  await b.deliver(a.outgoing());
  assert.equal(b.view().pending, 1);
  assert.notEqual(b.outgoing()[0]?.wire, missing[0]?.wire);
  await a.deliver(b.take());
  assert.equal(a.view().waiting, false);
  assert.equal(a.view().pending, 0);
  assert.equal(a.view().epoch, "1");
  assert.deepEqual(a.view().entries, []);
  await a.act({ type: "send", content: { text: "connected" } });
  await b.deliver(a.take());
  assert.equal(b.view().entries[0]?.content.text, "connected");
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
  const remember = inbox();
  assert.deepEqual(assemble(remember([first])), []);
  assert.deepEqual(assemble(remember(rest))[0]?.packet, packet);
  assert.deepEqual(assemble(inbox()(rest)), []);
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
