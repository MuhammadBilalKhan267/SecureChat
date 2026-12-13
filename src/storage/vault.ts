import { openDB, type DBSchema } from "idb";
import { hash, utf8, text } from "../protocol/codec.ts";
import { identity, type Identity } from "../protocol/session.ts";
import type { Conversation } from "../protocol/conversation.ts";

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

// Only the extension can resolve local record addresses. Remember a bounded
// window of message IDs per conversation. Never merge two known histories.
type Binding = { address: string; anchors: string[] };
export class RouteConflict extends Error {}

// The old reader allocated an address even for a scroll window with no
// session. It may have saved only replay IDs for packets it could not use.
async function provisional(address: string) {
  const state = await load<Conversation>("chat/" + locationKey(address));
  return (
    !state ||
    (state.stage?.kind === "idle" &&
      state.entries.length === 0 &&
      state.outbox.length === 0 &&
      state.declined.length === 0 &&
      state.requests.length === 0 &&
      !state.lastRotation &&
      !state.sent &&
      !Object.keys(state.labels).length)
  );
}

async function resolveRows(scope: string, ids: string[], expected?: string) {
  if (!ids.length || ids.length > 160)
    throw Error("Missing conversation anchors");
  const name = "routes/" + locationKey(scope);
  const records = (await load<Binding[]>(name)) ?? [];
  let anchors = ids.map(locationKey);
  const visible = new Set(anchors);
  const matches = records.filter((record) =>
    record.anchors.some((key) => visible.has(key)),
  );
  let known = matches[0];
  if (expected && !matches.some((item) => item.address === expected))
    throw new RouteConflict("Missing original conversation anchors");
  if (matches.length > 1) {
    // Resolve only a single durable record with its own visible anchors.
    // Do not transfer any row IDs, pins, or state across addresses.
    let saved: Binding | undefined;
    for (const match of matches) {
      if (await provisional(match.address)) continue;
      if (saved) throw new RouteConflict("Multiple saved conversations");
      saved = match;
    }
    known = saved ?? matches.find((match) => match.address === expected);
    if (!known) throw new RouteConflict("Ambiguous conversation anchors");
    const elsewhere = new Set(
      matches.filter((m) => m !== known).flatMap((m) => m.anchors),
    );
    anchors = anchors.filter((anchor) => !elsewhere.has(anchor));
  }
  if (known && anchors.every((key) => known.anchors.includes(key)))
    return known.address;
  const binding = known ?? {
    address: scope + "/" + crypto.randomUUID(),
    anchors: [],
  };
  binding.anchors = [
    ...binding.anchors.filter((key) => !visible.has(key)),
    ...anchors,
  ].slice(-320);
  if (!known) records.push(binding);
  const { db } = await (connection ??= connect());
  await db.put("records", await write(name, records), name);
  return binding.address;
}

export function bindRows(scope: string, ids: string[], expected?: string) {
  return navigator.locks.request("securechat", () =>
    resolveRows(scope, ids, expected),
  );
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
  run: (
    state: T,
    profile: Profile,
    save: () => Promise<void>,
    verifyRows: (scope: string, ids: string[]) => Promise<void>,
  ) => Promise<R>,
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
    // The outbox owns this lock through submission. Resolve intermediate
    // windows here, without asking for the same lock a second time.
    const verifyRows = async (scope: string, ids: string[]) => {
      if ((await resolveRows(scope, ids, address)) !== address)
        throw new RouteConflict("Conversation changed during delivery");
    };
    return run(state, profile, save, verifyRows);
  });
}
