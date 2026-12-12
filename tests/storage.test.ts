import "fake-indexeddb/auto";
import { openDB } from "idb";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getProfile,
  restore,
  transact,
  locationKey,
} from "../src/storage/vault.ts";
import { backup, decryptBackup } from "../src/storage/backup.ts";
import { identity } from "../src/protocol/session.ts";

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
