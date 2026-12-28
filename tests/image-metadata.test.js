import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import jpeg from "jpeg-js";
import { optimizeImageForUpload } from "../src/shared/image-optimizer";
import { webp } from "../src/shared/images/webp";
import { jpegtran, oxipng } from "../src/shared/images/codecs";

vi.mock("../src/shared/images/codecs", () => ({ jpegtran: vi.fn(), oxipng: vi.fn() }));
const cat = (...parts) => Buffer.concat(parts.map(x => Buffer.from(x)));
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u32le = n => u32(n).reverse();
const exif = Buffer.from("4d4d002a00000008000101120003000000010008000000000000", "hex");
const minimal = Buffer.from("49492a0008000000010012010300010000000800000000000000", "hex");
const secret = "GPS secret";
const strip = async (type, bytes, codec = vi.fn()) => {
  const file = new File([bytes], "input", { type: "image/" + type });
  return Buffer.from(await (await optimizeImageForUpload(file, codec)).arrayBuffer());
};

const chunk = (type, data) => cat(u32(data.length), type, data, u32(crc32(cat(type, data))));
const head = cat(Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", cat(u32(1), u32(1), [8, 3, 0, 0, 0])));
const frame = n => chunk("fcTL", cat(u32(n), u32(1), u32(1), u32(0), u32(0), [0, 5, 0, 100, 0, 0]));
const animation = cat(chunk("iCCP", cat("rgb\0\0", deflateSync("profile"))), chunk("PLTE", [0, 0, 0, 255, 255, 255]),
  chunk("tRNS", [0, 255]), chunk("acTL", cat(u32(2), u32(0))), frame(0),
  chunk("IDAT", deflateSync(Buffer.from([0, 1]))), frame(1),
  chunk("fdAT", cat(u32(2), deflateSync(Buffer.from([0, 0])))), chunk("IEND", []));
const apng = cat(head, animation);

it("keeps every nonmetadata APNG byte including palette, transparency, ICC, frame timing and pixels", async () => {
  const privateChunks = ["tEXt", "iTXt", "zTXt"].map(name => chunk(name, secret));
  expect(await strip("png", apng)).toEqual(apng);
  expect(await strip("png", cat(head, ...privateChunks, animation))).toEqual(apng);
  const oriented = cat(head, chunk("eXIf", minimal), animation);
  expect(await strip("png", cat(head, ...privateChunks, chunk("eXIf", cat(exif, secret)), animation))).toEqual(oriented);
  expect(await strip("png", oriented)).toEqual(oriented);
  const damaged = Buffer.from(apng);
  damaged[30] ^= 1;
  await expect(strip("png", damaged)).rejects.toMatchObject({ code: "METADATA_UNREADABLE" });
  await expect(strip("png", cat(head, chunk("eXIf", [0]), animation))).rejects.toMatchObject({ code: "METADATA_UNREADABLE" });
});

const riff = (...chunks) => {
  const payload = cat("WEBP", ...chunks);
  return cat("RIFF", u32le(payload.length), payload);
};
const part = (name, bytes) => cat(name, u32le(bytes.length), bytes, Buffer.alloc(bytes.length % 2));
const asset = name => readFileSync("src/ui/characters/images/" + name + ".webp");
const transparent = asset("no-portrait-card");
const extended = flags => part("VP8X", cat([flags, 0, 0, 0], transparent.subarray(24, 30)));
const webFrame = part("ANMF", cat(Buffer.alloc(6), transparent.subarray(24, 30), [100, 0, 0, 0], transparent.subarray(30)));
const animated = [part("ICCP", "profile"), part("ANIM", [0, 0, 0, 0, 1, 0]), webFrame, webFrame];

it("repairs stale WebP metadata flags without writing into an input view", () => {
  const source = riff(extended(0x3e), ...animated);
  const copy = Buffer.from(source);
  const result = webp(source).bytes;
  expect(source.equals(copy)).toBe(true);
  expect(Buffer.from(result).equals(riff(extended(0x32), ...animated))).toBe(true);
});

it("preserves VP8, VP8L and animated WebP bytes, including ALPH, ICC and odd padding", async () => {
  const lossless = riff(part("VP8L", Buffer.from("2f00000010071011118888fe0700", "hex")));
  for (const b of [lossless, asset("card-marble"), transparent, riff(extended(0x32), ...animated)]) {
    expect((await strip("webp", b)).equals(b)).toBe(true);
  }
  const privateWeb = riff(extended(0x3e), ...animated, part("EXIF", cat("Exif\0\0", exif, secret)), part("XMP ", "odd"));
  expect((await strip("webp", privateWeb)).equals(riff(extended(0x3a), ...animated, part("EXIF", minimal)))).toBe(true);
  const upright = Buffer.from(minimal);
  upright[18] = 1;
  expect((await strip("webp", riff(extended(0x3e), ...animated, part("EXIF", upright), part("XMP ", secret))))
    .equals(riff(extended(0x32), ...animated))).toBe(true);
  await expect(strip("webp", privateWeb.subarray(0, -2))).rejects.toMatchObject({ code: "METADATA_UNREADABLE" });
});

const tiny = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
const app = (name, data) => cat([33, 255, 11], name, [data.length], data, [0]);
const comment = cat([33, 254, secret.length], secret, [0]);
const gif = (...ext) => cat(tiny.subarray(0, 19), ...ext, tiny.subarray(19));
it.each(["ANIMEXTS1.0", "NETSCAPE2.0"])("retains GIF %s, ICC, transparency and image blocks byte-for-byte", async name => {
  const keep = [app(name, [1, 3, 0]), app("ICCRGBG1012", "profile"), [33, 249, 4, 1, 7, 0, 0, 0]];
  expect(await strip("gif", gif(...keep))).toEqual(gif(...keep));
  expect(await strip("gif", gif(comment, app("XMP DataXMP", secret), app("PRIVATE0000", secret), ...keep))).toEqual(gif(...keep));
});

const photo = jpeg.encode({ data: Buffer.alloc(16), width: 2, height: 2 }).data;
function resize(type, width, height) {
  if (type === "png") return cat(head.subarray(0, 8), chunk("IHDR", cat(u32(width), u32(height), [8, 3, 0, 0, 0])), animation);
  const b = Buffer.from({ gif: tiny, jpeg: photo, webp: transparent }[type]);
  if (type === "gif") { b.writeUInt16LE(width, 6); b.writeUInt16LE(height, 8); }
  if (type === "webp") { b.writeUIntLE(width - 1, 24, 3); b.writeUIntLE(height - 1, 27, 3); }
  if (type === "jpeg") {
    const sof = b.indexOf(Buffer.from([255, 192]));
    b.writeUInt16BE(width, sof + 7); b.writeUInt16BE(height, sof + 5);
  }
  return b;
}

it.each(["png", "jpeg", "gif", "webp"])("checks %s dimensions and rejects broken input before any codec", async type => {
  const codec = vi.fn();
  for (const [w, h] of [[8193, 1], [7000, 7000]]) {
    await expect(strip(type, resize(type, w, h), codec)).rejects.toMatchObject({ code: "DIMENSIONS_EXCEEDED" });
  }
  await expect(strip(type, [1, 2, 3], codec)).rejects.toMatchObject({ code: "METADATA_UNREADABLE" });
  expect(codec).not.toHaveBeenCalled();
});
it("validates output dimensions too, and can only fall back to sanitized bytes", async () => {
  const pad = Buffer.alloc(3_000_001);
  const big = cat(gif(comment), pad);
  const codec = vi.fn(async () => gif(app("ICCRGBG1012", "profile")));
  expect(await strip("gif", big, codec)).toEqual(tiny);
  expect(Buffer.from(codec.mock.calls[0][0])).toEqual(tiny);
  oxipng.mockResolvedValueOnce(resize("png", 9000, 2));
  jpegtran.mockResolvedValueOnce(resize("jpeg", 9000, 2));
  for (const [type, bytes] of [["gif", tiny], ["jpeg", photo], ["png", apng]]) {
    await expect(strip(type, cat(bytes, pad), async () => resize("gif", 9000, 2)))
      .rejects.toMatchObject({ code: "DIMENSIONS_EXCEEDED" });
  }
});
it("caps stored WebP bytes after stripping, without compressing", async () => {
  const input = Buffer.alloc(10_000_000);
  const codec = vi.fn();
  const payload = transparent.subarray(30);
  const base = riff(extended(0x10), payload);
  expect((await strip("webp", riff(extended(0x14), payload, part("XMP ", input)), codec)).equals(base)).toBe(true);
  await expect(strip("webp", riff(extended(0x30), part("ICCP", input), payload), codec))
    .rejects.toMatchObject({ code: "OUTPUT_TOO_LARGE" });
  expect(codec).not.toHaveBeenCalled();
});

it("keeps the clean animation if compression drops ICC or changes timing", async () => {
  const keep = app("ICCRGBG1012", "profile");
  const control = [33, 249, 4, 1, 7, 0, 0, 0];
  const original = gif(keep, control);
  const big = cat(gif(comment, keep, control), Buffer.alloc(3_000_001));
  expect(await strip("gif", big, async () => gif(control))).toEqual(original);
  const timing = gif(control);
  const withLoop = gif(app("NETSCAPE2.0", [1, 0, 0]), control);
  expect(await strip("gif", cat(withLoop, Buffer.alloc(3_000_001)), async () => timing)).toEqual(withLoop);
  expect(await strip("gif", cat(timing, Buffer.alloc(3_000_001)), async () => tiny)).toEqual(timing);
});

it("fails closed when the browser cannot read the selected file", async () => {
  const file = new File(["test"], "x.png", { type: "image/png" });
  vi.spyOn(file, "arrayBuffer").mockRejectedValueOnce(new Error("unavailable"));
  await expect(optimizeImageForUpload(file, vi.fn())).rejects.toMatchObject({ code: "METADATA_UNREADABLE" });
});
