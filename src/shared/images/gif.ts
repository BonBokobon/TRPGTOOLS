import { ascii, check, dimensions, Rewrite, view, type Bytes } from "./binary";

function palette(flags: number) {
  return flags & 128 ? 6 << (flags & 7) : 0;
}

export function gif(b: Bytes) {
  const signature = ascii(b, 0, 6), d = view(b), out = new Rewrite(b);
  check(signature === "GIF87a" || signature === "GIF89a");
  const u16 = (p: number) => d.getUint16(p, true);
  const size = dimensions(u16(6), u16(8));
  let p = 13 + palette(b[10]), delay = 0, loop = -1;
  const delays: number[] = [];
  const profiles: Bytes[] = [];
  function blocks() {
    while (p < b.length) {
      const n = b[p++];
      if (!n) return;
      p += n;
    }
    throw new Error("Unterminated GIF data");
  }
  while (p < b.length) {
    const start = p, marker = b[p++];
    if (marker === 0x3b) {
      check(delays.length);
      return { ...size, bytes: out.finish(p), delays, loop, profiles };
    }
    if (marker === 0x2c) {
      const frame = dimensions(u16(p + 4), u16(p + 6));
      check(u16(p) + frame.width <= size.width && u16(p + 2) + frame.height <= size.height);
      const local = palette(b[p + 8]);
      check(local || palette(b[10]));
      p += 9 + local;
      check(b[p] >= 2 && b[p] <= 8 && b[p + 1]);
      ++p;
      blocks();
      delays.push(delay);
      delay = 0;
      continue;
    }
    check(marker === 0x21);
    const label = b[p++];
    if (label === 0xf9) {
      check(b[p] === 4 && b[p + 5] === 0);
      delay = u16(p + 2);
      p += 6;
    } else if (label === 0xff) {
      check(b[p] === 11);
      const app = ascii(b, p + 1, 11);
      p += 12;
      const data = p;
      blocks();
      if (app === "NETSCAPE2.0" || app === "ANIMEXTS1.0") {
        check(b[data] === 3 && b[data + 1] === 1 && p === data + 5);
        loop = u16(data + 2);
      } else if (app === "ICCRGBG1012") {
        profiles.push(b.subarray(start, p));
      } else out.replace(start, p);
    } else {
      check(label === 0xfe || label === 1);
      blocks();
      out.replace(start, p);
    }
  }
  throw new Error("Missing GIF trailer");
}
