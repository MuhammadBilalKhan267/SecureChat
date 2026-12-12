import test from "node:test";
import { frames } from "../src/protocol/transport.ts";

import assert from "node:assert/strict";
import {
  groupLimit,
  identity,
  ticket,
  start,
  enter,
  change,
  seal,
  open,
  roster,
} from "../src/protocol/session.ts";
import { b64, bytes, utf8 } from "../src/protocol/codec.ts";

const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
test("the final available group seat fits the wire budget, and the next admission fails", async () => {
  const room = random();
  let session = await start(room, await identity(), "group");
  for (let seat = 1; seat < groupLimit; seat++) {
    const local = await ticket(room, await identity());
    const result = await change(session, { add: local.request });
    const joined = await enter(session, local, result.welcome!);
    assert.equal(roster(joined).length, seat + 1);
    assert.ok(
      frames({
        type: "change",
        room,
        target: roster(joined)[seat]!.key,
        commit: result.commit,
        welcome: result.welcome,
      }).length <= 9,
    );
    session = result.session;
  }
  await assert.rejects(
    change(session, { add: (await ticket(room, await identity())).request }),
  );
});
test("direct peers decrypt out of order once and reject tampering, outsiders and excess members", async () => {
  const room = random(),
    alice = await start(room, await identity(), "direct");
  const bob = await ticket(room, await identity());
  await assert.rejects(
    change(alice, { add: (await ticket(random(), await identity())).request }),
  );
  const add = await change(alice, { add: bob.request });
  assert.ok(add.welcome);
  const joined = await enter(alice, bob, add.welcome);
  await assert.rejects(
    change(add.session, {
      add: (await ticket(room, await identity())).request,
    }),
  );
  await assert.rejects(change(joined, { rotate: true }));
  const one = await seal(add.session, utf8.encode("one"));
  const two = await seal(one.session, utf8.encode("two"));
  const bad = bytes(two.packet);
  bad[bad.length - 1] = bad.at(-1)! ^ 1;
  await assert.rejects(open(joined, b64(bad)));
  const second = await open(joined, two.packet);
  assert.equal(second.kind, "data");
  assert.deepEqual(second.data, utf8.encode("two"));
  const first = await open(second.session, one.packet);
  assert.equal(first.kind, "data");
  assert.deepEqual(first.data, utf8.encode("one"));
  await assert.rejects(open(first.session, one.packet));
});

test("group epochs exclude late arrivals and evicted readers even if they kept old state", async () => {
  const room = random(),
    owner = await start(room, await identity(), "group");
  const b = await ticket(room, await identity()),
    c = await ticket(room, await identity());
  const first = await change(owner, { add: b.request });
  const bob = await enter(owner, b, first.welcome!);
  const old = await seal(first.session, utf8.encode("private"));
  const next = await change(old.session, { add: c.request });
  const carol = await enter(owner, c, next.welcome!);
  await assert.rejects(open(carol, old.packet));
  const accepted = await open(bob, next.commit);
  assert.equal(accepted.kind, "change");
  assert.deepEqual(roster(accepted.session), roster(carol));
  const removal = await change(next.session, { remove: 1 });
  const removed = await open(accepted.session, removal.commit);
  assert.equal(removed.kind, "removed");
  const remaining = await open(carol, removal.commit);
  assert.equal(remaining.kind, "change");
  const rotated = await change(removal.session, { rotate: true });
  const current = await open(remaining.session, rotated.commit);
  assert.equal(current.kind, "change");
  const msg = await seal(current.session, utf8.encode("after"));
  await assert.rejects(open(accepted.session, msg.packet));
  assert.equal((await open(rotated.session, msg.packet)).kind, "data");
});
