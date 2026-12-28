import { MAX_EDGE, MAX_PIXELS } from "../image-limits";
import { ImageOptimizationError } from "../image-optimization-error";

export type Bytes = Uint8Array<ArrayBuffer>;
export const view = (bytes: Bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
export const ascii = (bytes: Bytes, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

export function check(valid: unknown): asserts valid {
  if (!valid) throw new ImageOptimizationError("METADATA_UNREADABLE", "Invalid image structure");
}

export function dimensions(width: number, height: number) {
  check(width && height);
  if (width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) {
    throw new ImageOptimizationError("DIMENSIONS_EXCEEDED", "Image too large");
  }
  return { width, height };
}

// Copy unchanged ranges, never the skipped bytes. Avoid retaining one slice per marker.
export class Rewrite {
  private cursor = 0;
  private length = 0;
  private output?: Bytes;
  constructor(private readonly source: Bytes) {}

  replace(start: number, end: number, replacement?: Bytes) {
    check(this.cursor <= start && start <= end && end <= this.source.length);
    const needed = this.length + start - this.cursor + (replacement?.length ?? 0);
    if (!this.output || this.output.length < needed) {
      const next = new Uint8Array(Math.max(this.source.length + 64, needed));
      if (this.output) next.set(this.output.subarray(0, this.length));
      this.output = next;
    }
    this.output.set(this.source.subarray(this.cursor, start), this.length);
    if (replacement) this.output.set(replacement, needed - replacement.length);
    this.length = needed;
    this.cursor = end;
  }

  finish(end: number) {
    if (!this.output) return this.source.subarray(0, end);
    this.replace(end, end);
    return this.output.subarray(0, this.length);
  }
}

// EXIF's TIFF header can be bare or preceded by the JPEG identifier.
// Only IFD0 Orientation is needed. Do not copy GPS/thumbnail offsets or follow them.
export function orientation(bytes: Bytes): number {
  if (ascii(bytes, 0, 6) === "Exif\0\0") bytes = bytes.subarray(6);
  const order = ascii(bytes, 0, 2);
  check(order === "II" || order === "MM");
  const le = order === "II", d = view(bytes);
  check(d.getUint16(2, le) === 42);
  const offset = d.getUint32(4, le);
  const count = d.getUint16(offset, le);
  check(offset >= 8 && offset + 2 + count * 12 + 4 <= bytes.length);
  let result: number | undefined;
  for (let i = 0; i < count; ++i) {
    const p = offset + 2 + i * 12;
    if (d.getUint16(p, le) !== 0x112) continue;
    check(result === undefined && d.getUint16(p + 2, le) === 3 && d.getUint32(p + 4, le) === 1);
    result = d.getUint16(p + 8, le);
    check(result >= 1 && result <= 8);
  }
  return result ?? 1;
}

export const tiff = (value: number) => Uint8Array.of(
  0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, value, 0, 0, 0, 0, 0, 0, 0,
);
