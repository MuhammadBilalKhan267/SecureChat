import { z } from "zod";
import { b64, bytes, ensure, hash, utf8, text } from "./codec.ts";
import { sign, verify, type Identity, type Mode } from "./session.ts";

const digest = z.base64().length(44);
const body = z.string().min(1).max(360000);
const invite = z.strictObject({
  type: z.literal("invite"),
  room: digest,
  mode: z.enum(["direct", "group"]),
  created: z.int().positive(),
  publicKey: z.base64().max(3000),
  signature: z.base64().max(5000),
});
const schema = z.discriminatedUnion("type", [
  invite,
  z.strictObject({
    type: z.literal("request"),
    room: digest,
    request: body.max(24000),
    retry: z.uuidv4().optional(),
  }),
  z.strictObject({
    type: z.literal("welcome"),
    room: digest,
    target: digest,
    welcome: body,
    retry: body.max(8000).optional(),
  }),
  z.strictObject({
    type: z.literal("change"),
    room: digest,
    commit: body,
    welcome: body.nullable(),
    target: digest.nullable(),
  }),
  z.strictObject({ type: z.literal("data"), room: digest, packet: body }),
]);
export type Packet = z.infer<typeof schema>;
export type Invite = z.infer<typeof invite>;

export const lifetime = 7 * 24 * 3600 * 1000;
function transcript(fields: Omit<Invite, "signature">) {
  return [
    "SC1",
    "invite",
    fields.mode,
    fields.room,
    fields.created,
    fields.publicKey,
  ].join("|");
}
export async function invitation(
  id: Identity,
  mode: Mode,
  now: number,
): Promise<Invite> {
  const fields = {
    type: "invite" as const,
    mode,
    room: b64(crypto.getRandomValues(new Uint8Array(32))),
    created: now,
    publicKey: id.publicKey,
  };
  return renew(fields, id);
}
export async function renew(
  fields: Omit<Invite, "signature">,
  id: Identity,
): Promise<Invite> {
  return { ...fields, signature: await sign(id, transcript(fields)) };
}
export async function verifyInvitation(value: Invite, mode: Mode, now: number) {
  ensure(
    value.mode === mode &&
      value.created <= now + 300000 &&
      value.created + lifetime > now,
  );
  await verify(value.publicKey, transcript(value), value.signature);
  return hash(bytes(value.publicKey));
}

// Keep JSON punctuation out of the rich text editor.
const safe = (value: string) =>
  value.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "~");
const partSize = 44000;
const parts = 9;
export const maxFrame = partSize + 64;
export function frames(packet: Packet) {
  const encoded = b64(utf8.encode(JSON.stringify(schema.parse(packet))));
  ensure(encoded.length <= partSize * parts);
  const id = safe(hash(utf8.encode(encoded)));
  const count = Math.ceil(encoded.length / partSize);
  return Array.from(
    { length: count },
    (_, i) =>
      "SC1." +
      id +
      "." +
      i +
      "." +
      count +
      "." +
      encoded.slice(i * partSize, (i + 1) * partSize),
  );
}

export type Row = { id: string; author: string; label: string; wire: string };
export type Incoming = {
  id: string;
  author: string;
  label: string;
  packet: Packet;
};

// Scope to a single mounted conversation. Retain only bounded SC1 rows so
// virtualizing an earlier bubble does not tear down a multipart packet.
export function inbox() {
  const recent = new Map<string, Row>();
  let size = 0;
  return (rows: Row[]) => {
    for (const row of rows) {
      if (row.wire.length > maxFrame || !row.wire.startsWith("SC1.")) continue;
      const previous = recent.get(row.id);
      if (previous) {
        size -= previous.wire.length;
        recent.delete(row.id);
      }
      recent.set(row.id, row);
      size += row.wire.length;
      while (recent.size > 160 || size > 3000000) {
        const first = recent.values().next().value!;
        size -= first.wire.length;
        recent.delete(first.id);
      }
    }
    return [...recent.values()];
  };
}

export function assemble(rows: Row[]): Incoming[] {
  const pending = new Map<
    string,
    { count: number; pieces: Map<number, string> }
  >();
  const done = new Map<string, Incoming>();
  for (const row of rows) {
    if (row.wire.length > maxFrame) continue;
    const match = /^SC1\.([A-Za-z0-9_-]{43}~)\.([0-8])\.([1-9])\.(.+)$/.exec(
      row.wire,
    );
    if (!match) continue;
    const [, id, index, total, body] = match;
    if (!id || !index || !total || !body) continue;
    if (
      +index >= +total ||
      body.length > partSize ||
      (+index < +total - 1 && body.length !== partSize)
    )
      continue;
    const key = row.author + ":" + id;
    const group = pending.get(key) ?? {
      count: +total,
      pieces: new Map<number, string>(),
    };
    if (group.count !== +total || done.has(key)) continue;
    pending.set(key, group);
    group.pieces.set(+index, body);
    if (group.pieces.size !== group.count) continue;
    const encoded = Array.from({ length: group.count }, (_, i) =>
      group.pieces.get(i),
    ).join("");
    if (safe(hash(utf8.encode(encoded))) !== id) continue;
    try {
      const json = text.decode(bytes(encoded));
      const packet = schema.parse(JSON.parse(json));
      if (JSON.stringify(packet) === json)
        done.set(key, { id, author: row.author, label: row.label, packet });
    } catch {
      continue;
    }
  }
  return [...done.values()];
}
