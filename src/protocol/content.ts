import { z } from "zod";
import { ensure, bytes, utf8, text } from "./codec.ts";

export const imageLimit = 160000;
const schema = z
  .strictObject({
    text: z.string().max(4096),
    image: z
      .base64()
      .max(4 * Math.ceil(imageLimit / 3))
      .optional(),
  })
  .refine((v) => v.text.trim() || v.image);
export type Content = z.infer<typeof schema>;
function validate(value: unknown) {
  const content = schema.parse(value);
  if (content.image) {
    const data = bytes(content.image);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // Only allow a simple, lossy WebP with one VP8 key frame. Check dimensions
    // before handing untrusted images to the browser decoder.
    ensure(
      data.length >= 30 &&
        data.length <= imageLimit &&
        text.decode(data.subarray(0, 4)) === "RIFF" &&
        view.getUint32(4, true) + 8 === data.length &&
        text.decode(data.subarray(8, 16)) === "WEBPVP8 " &&
        view.getUint32(16, true) + (view.getUint32(16, true) % 2) + 20 ===
          data.length &&
        (view.getUint8(20) & 1) === 0 &&
        data[23] === 0x9d &&
        data[24] === 1 &&
        data[25] === 42,
    );
    for (const offset of [26, 28]) {
      const size = view.getUint16(offset, true) & 0x3fff;
      ensure(size > 0 && size <= 1600);
    }
  }
  return content;
}
export const serialize = (content: Content) =>
  utf8.encode(JSON.stringify(validate(content)));
export const deserialize = (data: Uint8Array) =>
  validate(JSON.parse(text.decode(data)));
