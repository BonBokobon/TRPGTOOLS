// Run the actual Pages artifacts with local files only. The classic GIF worker
// has its own global scope, as in a browser. No fetch can reach the network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { deflateSync, crc32 } from "node:zlib";
import { pathToFileURL } from "node:url";
import jpeg from "jpeg-js";
import gif from "omggif";

const base = pathToFileURL(process.cwd() + "/dist/images/");
const read = name => readFileSync(new URL(name, base));
let fail, requested = [];
async function localFetch(name) {
  const url = new URL(String(name).replace("https://local.invalid/", base.href), base);
  assert(url.href.startsWith(base.href));
  requested.push(url.href);
  if (fail) throw Error("unavailable");
  return new Response(readFileSync(url), { headers: { "Content-Type": "application/wasm" } });
}
globalThis.fetch = localFetch;
globalThis.WorkerGlobalScope = class {};
globalThis.self = { location: { href: new URL("optimize.worker.js", base).href } };
await import(self.location.href);
const start = self.onmessage;
const ctx = {
  fetch: localFetch, WorkerGlobalScope, URL, console, WebAssembly, Response, TextDecoder, TextEncoder,
  location: { href: "https://local.invalid/gifsicle.worker.js" },
  importScripts: name => runInNewContext(read(name).toString(), ctx),
  setTimeout, clearTimeout, ArrayBuffer, Uint8Array,
};
ctx.self = ctx;
runInNewContext(read("gifsicle.worker.js").toString(), ctx);

let result, gifInput, gifOutput;
ctx.postMessage = data => {
  gifOutput = Buffer.from(data);
  self.onmessage({ data });
};
self.postMessage = data => {
  if (data instanceof ArrayBuffer) {
    gifInput = Buffer.from(data);
    void ctx.onmessage({ data });
  } else result = data;
};
async function run(type, input, failure = false) {
  fail = failure;
  result = undefined;
  await start({ data: new File([input], "image", { type }) });
  return result;
}
async function compress(type, input) {
  assert(input.length > 3_000_000);
  assert.equal((await run(type, input, true)).code, "OPTIMIZATION_FAILED");
  requested = [];
  const answer = await run(type, input);
  assert.equal(answer.ok, true, type + " " + answer.code);
  assert(requested.length > 0);
  const output = Buffer.from(await answer.file.arrayBuffer());
  assert(output.length < input.length && !output.includes("LOCATION"));
  return output;
}

const cat = (...parts) => Buffer.concat(parts.map(p => Buffer.from(p)));
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const chunk = (name, data) => cat(u32(data.length), name, data, u32(crc32(cat(name, data))));
const sig = Buffer.from("89504e470d0a1a0a", "hex");
const header = chunk("IHDR", cat(u32(1000), u32(800), [8, 6, 0, 0, 0]));
const png = cat(sig, header, chunk("tEXt", "GPS\0LOCATION"),
  chunk("IDAT", deflateSync(Buffer.alloc(800 * 4001), { level: 0 })), chunk("IEND", []));
const smaller = await compress("image/png", png);
assert(smaller.length < 3000);

// Real JPEG scan with APP1, ICC, XMP, MPF, IPTC, comments and a second image.
const marker = (id, data) => cat([255, id, (data.length + 2) >> 8, (data.length + 2) & 255], data);
const exif = Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex");
const app1 = marker(225, cat("Exif\0\0", exif, "GPS LOCATION camera"));
const icc = marker(226, "ICC_PROFILE\0\x01\x01profile");
const pixels = Buffer.alloc(128 * 128 * 4).map((_, i) => (i * 27 + (i >> 7)) & 255);
const photo = jpeg.encode({ width: 128, height: 128, data: pixels }, 88).data;
const clean = cat(photo.subarray(0, 2), icc, photo.subarray(2));
const annotated = cat(photo.subarray(0, 2), app1, icc, marker(225, "XMP LOCATION"), marker(226, "MPF LOCATION"),
  marker(237, "IPTC LOCATION"), marker(254, "LOCATION"), photo.subarray(2), [255, 216], app1, photo.subarray(2));
const large = cat(annotated.subarray(0, 2), ...Array(51).fill(marker(254, Buffer.alloc(60000))), annotated.subarray(2));
const tran = await compress("image/jpeg", large);
assert(tran.includes(icc) && tran.includes(exif) && tran.includes(Buffer.from([255, 194])));
assert.deepEqual(jpeg.decode(tran).data, jpeg.decode(photo).data);
assert.deepEqual(Buffer.from(await (await run("image/jpeg", clean)).file.arrayBuffer()), clean);
const small = Buffer.from(await (await run("image/jpeg", annotated)).file.arrayBuffer());
assert(!small.includes("LOCATION") && small.includes(exif) && small.includes(icc));
assert.deepEqual(jpeg.decode(small).data, jpeg.decode(photo).data);
assert.equal(small.indexOf(Buffer.from([255, 217])), small.length - 2);

// Transparent moving checkerboard. A large removable comment tests that the
// original length controls compression and only clean bytes reach Gifsicle.
const buffer = Buffer.alloc(100000);
const writer = new gif.GifWriter(buffer, 160, 100, { loop: 3, palette: [0, 0xffffff, 0xff0000, 0xff00] });
for (let i = 0; i < 4; i++) {
  const frame = Buffer.alloc(16000).map((_, n) => (n % 160 < 20 + i * 3) ? 0 : (n % 3) + 1);
  writer.addFrame(0, 0, 160, 100, frame, { delay: 7 + i, transparent: 0, disposal: 2 });
}
const animation = buffer.subarray(0, writer.end());
const bigComment = cat([33, 254], ...Array(12000).fill(cat([255], Buffer.alloc(255))), [8], "LOCATION", [0]);
const bigGif = cat(animation.subarray(0, -1), bigComment, [59]);
const optimized = await compress("image/gif", bigGif);
assert.deepEqual(gifInput, animation);
assert(gifOutput.length > 0);
const original = new gif.GifReader(animation);
for (const binary of [gifOutput, optimized]) {
  const reader = new gif.GifReader(binary);
  assert.equal(reader.numFrames(), 4);
  assert.equal(reader.loopCount(), 3);
  function alpha(r, i) {
    const rgba = Buffer.alloc(16000 * 4);
    r.decodeAndBlitFrameRGBA(i, rgba);
    return rgba.filter((_, n) => n % 4 === 3);
  }
  for (let i = 0; i < 4; ++i) {
    assert.equal(reader.frameInfo(i).delay, 7 + i);
    assert.deepEqual(alpha(reader, i), alpha(original, i));
  }
}

for (const [type, bytes] of [["image/png", png], ["image/jpeg", photo], ["image/gif", animation],
  ["image/webp", Buffer.from("RIFFxxxxWEBPVP8X")]]) {
  assert.equal((await run(type, bytes.subarray(0, -1))).code, "METADATA_UNREADABLE");
}
