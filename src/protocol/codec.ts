import { base64ToBytes, bytesToBase64, type Decoder } from "ts-mls";
import { sha256 } from "@noble/hashes/sha2.js";

export const utf8 = new TextEncoder();
export const text = new TextDecoder("utf-8", { fatal: true });
export const b64 = bytesToBase64;
export const hash = (bytes: Uint8Array) => b64(sha256(bytes));

export function ensure(
  condition: unknown,
  reason = "Invalid SecureChat data",
): asserts condition {
  if (!condition) throw new Error(reason);
}

export function bytes(encoded: string) {
  const value = base64ToBytes(encoded);
  ensure(b64(value) === encoded);
  return value;
}

export function unpack<T>(decoder: Decoder<T>, encoded: string) {
  const input = bytes(encoded);
  const decoded = decoder(input, 0);
  ensure(decoded && decoded[1] === input.length);
  return decoded[0];
}
