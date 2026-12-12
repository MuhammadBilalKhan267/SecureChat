import { openDB, type DBSchema } from "idb";
import { hash, utf8, text } from "../protocol/codec.ts";
import { identity, type Identity } from "../protocol/session.ts";

export type Profile = { id: Identity; pins: Record<string, string> };
export const locationKey = (address: string) => hash(utf8.encode(address));
type RecordBox = { iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer };
interface Store extends DBSchema {
  key: { key: string; value: CryptoKey };
  records: { key: string; value: RecordBox };
}

async function connect() {
  const db = await openDB<Store>("securechat", 1, {
    upgrade(db) {
      db.createObjectStore("key");
      db.createObjectStore("records");
    },
  });
  // Generate outside the transaction. Only the first opener installs its key.
  const candidate = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const tx = db.transaction("key", "readwrite");
  const existing = await tx.store.get("local");
  if (!existing) await tx.store.add(candidate, "local");
  await tx.done;
  return { db, key: existing ?? candidate };
}
let connection: ReturnType<typeof connect> | undefined;

async function load<T>(name: string): Promise<T | undefined> {
  const { db, key } = await (connection ??= connect());
  const box = await db.get("records", name);
  if (!box) return;
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: box.iv, additionalData: utf8.encode(name) },
    key,
    box.sealed,
  );
  return JSON.parse(text.decode(plain));
}

async function write(name: string, value: unknown) {
  const { key } = await (connection ??= connect());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8.encode(name) },
    key,
    utf8.encode(JSON.stringify(value)),
  );
  return { iv, sealed };
}

export async function getProfile() {
  return load<Profile>("profile");
}

export async function restore(profile: Profile) {
  await navigator.locks.request("securechat", async () => {
    const { db } = await (connection ??= connect());
    await db.add("records", await write("profile", profile), "profile");
  });
}

// Hold the lock through delivery acknowledgment. Persist the next ratchet state
// and its exact outbox bytes together before exposing any bytes to the DOM.
export async function transact<T, R>(
  address: string,
  init: () => T,
  run: (state: T, profile: Profile, save: () => Promise<void>) => Promise<R>,
) {
  return navigator.locks.request("securechat", async () => {
    const name = "chat/" + locationKey(address);
    const existing = await getProfile();
    const profile: Profile = existing ?? { id: await identity(), pins: {} };
    const state = (await load<T>(name)) ?? init();
    const { db } = await (connection ??= connect());
    let previous = existing ? JSON.stringify(existing) : "";
    const save = async () => {
      const box = await write(name, state);
      const snapshot = JSON.stringify(profile);
      const user =
        previous === snapshot ? undefined : await write("profile", profile);
      const tx = db.transaction("records", "readwrite", {
        durability: "strict",
      });
      await tx.store.put(box, name);
      if (user) await tx.store.put(user, "profile");
      await tx.done;
      previous = snapshot;
    };
    return run(state, profile, save);
  });
}
