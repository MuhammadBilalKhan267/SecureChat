import { argon2idAsync } from "@noble/hashes/argon2.js";
import { z } from "zod";
import { ensure, text, utf8 } from "../protocol/codec.ts";
import { sign, verify } from "../protocol/session.ts";
import type { Profile } from "./vault.ts";

const magic = utf8.encode("SCB1");
export const maxBackup = 2_000_000;
const digest = z.base64().length(44);
const profileSchema = z.strictObject({
  id: z.strictObject({
    publicKey: z.base64().max(4000),
    secret: z.base64().max(8000),
  }),
  pins: z.record(digest, digest),
});

async function derive(passphrase: string, salt: Uint8Array) {
  ensure(passphrase.length >= 16 && passphrase.length <= 256);
  const material = await argon2idAsync(utf8.encode(passphrase), salt, {
    m: 65536,
    t: 3,
    p: 4,
    dkLen: 32,
  });
  try {
    return await crypto.subtle.importKey(
      "raw",
      new Uint8Array(material),
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    material.fill(0);
  }
}

export async function backup(profile: Profile, passphrase: string) {
  const header = crypto.getRandomValues(new Uint8Array(32));
  header.set(magic);
  const key = await derive(passphrase, header.subarray(4, 20));
  const data = utf8.encode(JSON.stringify(profileSchema.parse(profile)));
  ensure(data.length + header.length + 16 <= maxBackup);
  try {
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: header.subarray(20), additionalData: header },
      key,
      data,
    );
    return new Uint8Array([...header, ...new Uint8Array(ciphertext)]);
  } finally {
    data.fill(0);
  }
}

export async function decryptBackup(
  file: Uint8Array<ArrayBuffer>,
  passphrase: string,
): Promise<Profile> {
  ensure(
    file.length > 48 &&
      file.length <= maxBackup &&
      magic.every((byte, index) => file[index] === byte),
  );
  const key = await derive(passphrase, file.subarray(4, 20));
  const raw = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: file.subarray(20, 32),
      additionalData: file.subarray(0, 32),
    },
    key,
    file.subarray(32),
  );
  try {
    const profile = profileSchema.parse(JSON.parse(text.decode(raw)));
    const challenge = "securechat/backup/" + crypto.randomUUID();
    await verify(
      profile.id.publicKey,
      challenge,
      await sign(profile.id, challenge),
    );
    return profile;
  } finally {
    new Uint8Array(raw).fill(0);
  }
}
