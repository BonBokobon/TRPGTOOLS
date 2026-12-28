import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import init, { optimise } from "@jsquash/oxipng/codec/pkg/squoosh_oxipng.js";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function oversizedCompressiblePng(width: number, height: number): Buffer {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  const compressed = deflateSync(raw, { level: 0 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", new Uint8Array()),
  ]);
}

describe("OxiPNG WebAssembly optimizer", () => {
  it.each([[1000, 800], [1700, 1600]])("reduces a valid %ix%i PNG above 3 MB", async (width, height) => {
    const wasmPath = resolve(process.cwd(), "node_modules/@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm");
    const wasm = readFileSync(wasmPath);
    const wasmBytes = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
    await init(wasmBytes);

    const input = oversizedCompressiblePng(width, height);
    expect(input.byteLength).toBeGreaterThan(3_000_000);
    const output = optimise(input, 6, false, true);
    expect(output.byteLength).toBeLessThanOrEqual(10_000_000);
    expect(output.byteLength).toBeLessThan(input.byteLength);
  });
});
