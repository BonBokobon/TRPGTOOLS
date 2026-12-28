import { ascii, check, dimensions, orientation, Rewrite, tiff, view, type Bytes } from "./binary";

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

function crc(bytes: Bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = table[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function exif(angle: number) {
  const chunk = Uint8Array.of(0, 0, 0, 26, 101, 88, 73, 102, ...tiff(angle), 0, 0, 0, 0);
  view(chunk).setUint32(chunk.length - 4, crc(chunk.subarray(4, -4)));
  return chunk;
}

export function png(b: Bytes) {
  const d = view(b), out = new Rewrite(b);
  check(d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a);
  let size, angle = 1, seenExif = false, pixels = 0, ended = false;
  const profiles: Bytes[] = [];
  let frames = 0, controls = 0, sequence = 0;
  for (let p = 8; p < b.length;) {
    const n = d.getUint32(p), type = ascii(b, p + 4, 4), start = p + 8, end = start + n;
    check(end + 4 <= b.length && /^[A-Za-z]{4}$/.test(type));
    check(crc(b.subarray(p + 4, end)) === d.getUint32(end));
    if (p === 8) {
      check(type === "IHDR" && n === 13);
      size = dimensions(d.getUint32(start), d.getUint32(start + 4));
    } else {
      check(size && type !== "IHDR");
      if (pixels && type !== "IDAT") ended = true;
      switch (type) {
        case "iCCP":
          check(!profiles.length && !pixels);
          profiles.push(b.subarray(start, end));
          break;
        case "IDAT":
          check(!ended);
          pixels += n;
          break;
        case "eXIf":
          check(!seenExif);
          seenExif = true;
          angle = orientation(b.subarray(start, end));
          out.replace(p, end + 4, angle === 1 ? undefined : exif(angle));
          break;
        case "tEXt": case "zTXt": case "iTXt":
          out.replace(p, end + 4);
          break;
        case "acTL":
          check(!frames && !pixels && n === 8);
          frames = d.getUint32(start);
          check(frames);
          break;
        case "fcTL": {
          check(frames && n === 26 && d.getUint32(start) === sequence++);
          const frame = dimensions(d.getUint32(start + 4), d.getUint32(start + 8));
          check(frame.width + d.getUint32(start + 12) <= size.width &&
            frame.height + d.getUint32(start + 16) <= size.height);
          controls++;
          break;
        }
        case "fdAT":
          check(controls && pixels && n >= 4 && d.getUint32(start) === sequence++);
          break;
        case "IEND":
          check(pixels && !n && frames === controls);
          return { ...size, angle, frames, profiles, bytes: out.finish(end + 4) };
      }
    }
    p = end + 4;
  }
  throw new Error("Missing PNG IEND");
}
