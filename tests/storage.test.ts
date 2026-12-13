import "fake-indexeddb/auto";
import { openDB } from "idb";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bindRows,
  RouteConflict,
  getProfile,
  restore,
  transact,
  locationKey,
} from "../src/storage/vault.ts";
import { backup, decryptBackup } from "../src/storage/backup.ts";
import { identity } from "../src/protocol/session.ts";
import { initial } from "../src/protocol/conversation.ts";

test("a history-only window cannot lock out an overlapping saved chat or acquire its history", async () => {
  const scope = "history/direct";
  const saved = await bindRows(scope, ["recent"]);
  await transact(saved, initial, async (state, _, save) => {
    state.declined.push("closed-room");
    await save();
  });
  const older = await bindRows(scope, ["older"]);
  await transact(older, initial, async (state, _, save) => {
    state.seen.push("skipped");
    await save();
  });
  await assert.rejects(bindRows(scope, ["older"], saved), RouteConflict);
  assert.equal(await bindRows(scope, ["recent", "older"]), saved);
  assert.equal(await bindRows(scope, ["older", "recent"], older), saved);
  assert.equal(await bindRows(scope, ["recent", "older", "new"], saved), saved);
  assert.equal(await bindRows(scope, ["new"]), saved);
  assert.equal(await bindRows(scope, ["older"]), older);
  await transact(older, initial, async (state, _, save) => {
    state.declined.push("another-room");
    await save();
  });
  await assert.rejects(bindRows(scope, ["recent", "older"]), RouteConflict);
  await assert.rejects(
    bindRows(scope, ["recent", "older"], saved),
    RouteConflict,
  );
  assert.equal(await bindRows(scope, ["recent"]), saved);
});

test("standalone IDs resolve only within one account and cannot join previously separate histories", async () => {
  const first = await bindRows("account/direct", ["one", "two"]);
  const other = await bindRows("account/direct", ["three"]);
  assert.notEqual(first, other);
  assert.notEqual(await bindRows("different/direct", ["one"]), first);
  await assert.rejects(bindRows("account/direct", ["one", "three"]));
  await assert.rejects(bindRows("account/direct", ["three"], first));
  await assert.rejects(bindRows("account/direct", []));
  assert.equal(await bindRows("account/direct", ["two", "four"], first), first);
  assert.equal(await bindRows("account/direct", ["four"]), first);
});

test("restoration authenticates the identity, header and payload and excludes transport secrets", async () => {
  const id = await identity();
  const passphrase = crypto.randomUUID();
  const original = { id, pins: { [locationKey("chat")]: locationKey("peer") } };
  const blob = await backup(original, passphrase);
  assert.deepEqual(await decryptBackup(blob, passphrase), original);
  await assert.rejects(decryptBackup(blob, crypto.randomUUID()));
  for (const index of [4, blob.length - 1]) {
    const edited = blob.slice();
    edited[index] = edited[index]! ^ 1;
    await assert.rejects(decryptBackup(edited, passphrase));
  }
  await assert.rejects(
    backup({ ...original, ratchet: {} } as typeof original, passphrase),
  );
});

test("concurrent writers preserve the outbox across interruptions and reject record substitution", async () => {
  const send = async () =>
    transact(
      "chat",
      () => ({ counter: 0 }),
      async (state, _, save) => {
        state.counter++;
        await save();
        return state.counter;
      },
    );
  assert.deepEqual(await Promise.all([send(), send()]), [1, 2]);
  const profile = await getProfile();
  assert.ok(profile);
  await assert.rejects(restore(profile));
  await assert.rejects(
    transact(
      "chat",
      () => ({ counter: 0 }),
      async (state, _, save) => {
        state.counter++;
        await save();
        throw Error("transport closed");
      },
    ),
  );
  assert.equal(await send(), 4);
  const db = await openDB("securechat");
  await db.put(
    "records",
    await db.get("records", "profile"),
    "chat/" + locationKey("chat"),
  );
  await assert.rejects(send());
});
