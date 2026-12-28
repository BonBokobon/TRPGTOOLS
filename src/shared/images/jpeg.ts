import { ascii, check, dimensions, orientation, Rewrite, tiff, view, type Bytes } from "./binary";

export function jpeg(b: Bytes) {
  const d = view(b), out = new Rewrite(b);
  check(d.getUint16(0) === 0xffd8);
  let size, angle = 1, scan = false, started = false;
  const profiles: Bytes[] = [];
  let p = 2, entropyStart = -1;
  while (p < b.length) {
    // A progressive JPEG can carry APP/COM markers between scans.
    if (scan) {
      p = b.indexOf(0xff, p);
      check(p > entropyStart || (p === entropyStart && b[p + 1] === 0));
    }
    check(p >= 0 && b[p] === 0xff);
    const start = p;
    while (b[p] === 0xff) ++p;
    const m = b[p++];
    if (scan && (m === 0 || (m >= 0xd0 && m <= 0xd7))) continue;
    if (m === 0xd9) {
      check(started && size);
      return { ...size, angle, profiles, bytes: out.finish(p) };
    }
    scan = false;
    check(m >= 0xc0 && m <= 0xfe && !(m >= 0xd0 && m <= 0xd8));
    const length = d.getUint16(p), end = p + length;
    check(length >= 2 && end <= b.length);
    const data = b.subarray(p + 2, end);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      check(!size && data[5] && length === 8 + 3 * data[5]);
      size = dimensions(d.getUint16(p + 5), d.getUint16(p + 3));
    } else if (m === 0xda) {
      check(size && data[0] && length === 6 + 2 * data[0] && end < b.length);
      if (!started && angle !== 1) {
        const exif = Uint8Array.of(255, 225, 0, 34, 69, 120, 105, 102, 0, 0, ...tiff(angle));
        out.replace(start, start, exif);
      }
      entropyStart = end;
      scan = started = true;
    } else if ((m >= 0xe1 && m <= 0xef) || m === 0xfe) {
      if (m === 0xe1 && ascii(data, 0, 6) === "Exif\0\0") {
        const value = orientation(data);
        if (!started && angle === 1) angle = value;
      }
      if (m === 0xe2 && ascii(data, 0, 12) === "ICC_PROFILE\0") profiles.push(data);
      else out.replace(start, end);
    }
    p = end;
  }
  throw new Error("Missing JPEG EOI");
}
