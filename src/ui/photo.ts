import { b64, ensure } from "../protocol/codec.ts";
import { imageLimit } from "../protocol/content.ts";

// Chromium may add an ICC profile to a canvas export. Keep just the opaque
// VP8 chunk so the receiver can reject all metadata and animated containers.
function simpleWebp(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  for (let pos = 12; pos + 8 <= buffer.byteLength;) {
    const size = view.getUint32(pos + 4, true);
    const end = pos + 8 + size + (size % 2);
    ensure(end <= buffer.byteLength);
    if (view.getUint32(pos) === 0x56503820) {
      const result = new Uint8Array(12 + end - pos);
      result.set(new Uint8Array(buffer, 0, 12));
      result.set(new Uint8Array(buffer, pos, end - pos), 12);
      new DataView(result.buffer).setUint32(4, result.length - 8, true);
      return result;
    }
    pos = end;
  }
  throw Error("No VP8 image");
}

export async function preparePhoto(file: File) {
  ensure(
    ["image/png", "image/jpeg", "image/webp"].includes(file.type) &&
      file.size <= 12 * 1024 * 1024,
  );
  const bitmap = await createImageBitmap(file);
  try {
    ensure(bitmap.width * bitmap.height <= 40000000);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    ensure(ctx);
    for (const size of [1600, 1280, 960, 720, 480]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", 0.8),
      );
      if (blob && blob.size <= imageLimit)
        return b64(simpleWebp(await blob.arrayBuffer()));
    }
    throw Error("Photo too large");
  } finally {
    bitmap.close();
  }
}
