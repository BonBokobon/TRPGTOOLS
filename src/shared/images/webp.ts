import { ascii, check, dimensions, orientation, Rewrite, tiff, view, type Bytes } from "./binary";

function bitstream(kind: string, data: Bytes) {
  const d = view(data);
  if (kind === "VP8L") {
    check(data.length > 5 && data[0] === 0x2f && !(data[4] & 0xe0));
    const bits = d.getUint32(1, true);
    return dimensions(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
  }
  check(kind === "VP8 " && data.length > 10 && !(data[0] & 1) && ascii(data, 3, 3) === "\x9d\x01\x2a");
  return dimensions(d.getUint16(6, true) & 16383, d.getUint16(8, true) & 16383);
}

function* chunks(b: Bytes, from: number) {
  const d = view(b);
  for (let p = from; p < b.length;) {
    const n = d.getUint32(p + 4, true), end = p + 8 + n + (n & 1);
    check(end <= b.length);
    yield { kind: ascii(b, p, 4), p, end, data: b.subarray(p + 8, p + 8 + n) };
    p = end;
  }
}

const u24 = (b: Bytes, p: number) => b[p] | b[p + 1] << 8 | b[p + 2] << 16;

export function webp(b: Bytes) {
  check(ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP" && view(b).getUint32(4, true) === b.length - 8);
  const out = new Rewrite(b);
  let size, extended = false, anim = false, frames = 0, angle = 1, seenExif = false;
  for (const { kind, p, end, data } of chunks(b, 12)) {
    switch (kind) {
      case "VP8X":
        check(p === 12 && data.length === 10);
        extended = true;
        size = dimensions(1 + u24(data, 4), 1 + u24(data, 7));
        break;
      case "EXIF":
        check(extended && !seenExif);
        seenExif = true;
        angle = orientation(data);
        out.replace(p, end, angle === 1 ? undefined :
          Uint8Array.of(69, 88, 73, 70, 26, 0, 0, 0, ...tiff(angle)));
        break;
      case "XMP ":
        out.replace(p, end);
        break;
      case "ANIM":
        check(extended && !anim && !frames && data.length === 6);
        anim = true;
        break;
      case "ANMF": {
        check(anim && size && data.length >= 16);
        const frame = dimensions(1 + u24(data, 6), 1 + u24(data, 9));
        check(2 * u24(data, 0) + frame.width <= size.width && 2 * u24(data, 3) + frame.height <= size.height);
        let found = false;
        for (const part of chunks(data, 16)) {
          if (part.kind === "ALPH" && !found) continue;
          const actual = bitstream(part.kind, part.data);
          check(!found && actual.width === frame.width && actual.height === frame.height);
          found = true;
        }
        check(found);
        frames++;
        break;
      }
      case "VP8 ": case "VP8L": {
        check(!anim && !frames);
        const actual = bitstream(kind, data);
        check(!size || (size.width === actual.width && size.height === actual.height));
        size = actual;
        frames++;
        break;
      }
    }
  }
  check(size && frames && (!extended || Boolean(b[20] & 2) === anim));
  let bytes = out.finish(b.length);
  if (extended) {
    const flags = (b[20] & ~0x0c) | (angle === 1 ? 0 : 8);
    if (flags !== b[20]) {
      // Rewrite.finish can return a different view of the original buffer.
      if (bytes.buffer === b.buffer) bytes = new Uint8Array(bytes);
      bytes[20] = flags;
    }
  }
  if (bytes.length !== b.length) view(bytes).setUint32(4, bytes.length - 8, true);
  return { ...size, angle, frames, bytes };
}
