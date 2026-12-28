import { ImageOptimizationError } from "./image-optimization-error";
import { MAX_OPTIMIZE_INPUT_BYTES, MAX_STORED_BYTES, needsCompression } from "./image-limits";
import { check, type Bytes } from "./images/binary";
import { jpegtran, oxipng } from "./images/codecs";
import { gif } from "./images/gif";
import { jpeg } from "./images/jpeg";
import { png } from "./images/png";
import { webp } from "./images/webp";

function clean(type: string, input: Bytes) {
  try {
    switch (type) {
      case "image/png": return png(input);
      case "image/jpeg": return jpeg(input);
      case "image/webp": return webp(input);
      case "image/gif": return gif(input);
      default: throw new ImageOptimizationError("UNSUPPORTED_FORMAT", "Unsupported image");
    }
  } catch (error) {
    if (error instanceof ImageOptimizationError) throw error;
    throw new ImageOptimizationError("METADATA_UNREADABLE", "Cannot read image", { cause: error });
  }
}

type Image = ReturnType<typeof clean>;

function preservesPresentation(before: Image, after: Image) {
  if ("profiles" in before) {
    if (!("profiles" in after) || before.profiles.length !== after.profiles.length) return false;
    if (!before.profiles.every((data, i) => data.length === after.profiles[i].length &&
      data.every((byte, j) => byte === after.profiles[i][j]))) return false;
  }
  if ("delays" in before) {
    return "delays" in after && before.loop === after.loop &&
      before.delays.length === after.delays.length && before.delays.every((delay, i) => delay === after.delays[i]);
  }
  return "angle" in after && before.angle === after.angle &&
    (!("frames" in before) || ("frames" in after && before.frames === after.frames));
}

type Compress = (input: Bytes) => Promise<Uint8Array>;

// One request per worker. The input size (before stripping) determines whether
// to compress. Only sanitized data may cross the GIF worker boundary.
export async function optimizeImageForUpload(file: File, compressGif: Compress): Promise<File> {
  if (file.size > MAX_OPTIMIZE_INPUT_BYTES) throw new ImageOptimizationError("INPUT_TOO_LARGE", "Input exceeds 25 MiB");
  const input = await file.arrayBuffer().catch(cause => {
    throw new ImageOptimizationError("METADATA_UNREADABLE", "Cannot read file", { cause });
  });
  const original = clean(file.type, new Uint8Array(input));
  let bytes = original.bytes;
  if (needsCompression(file)) {
    const compress = file.type === "image/png" ? oxipng : file.type === "image/jpeg" ? jpegtran : compressGif;
    try {
      const result = await compress(bytes);
      const candidate = clean(file.type, new Uint8Array(result));
      check(candidate.width === original.width && candidate.height === original.height);
      if (candidate.bytes.length < bytes.length && preservesPresentation(original, candidate)) {
        bytes = candidate.bytes;
      }
    } catch (error) {
      if (error instanceof ImageOptimizationError && error.code === "DIMENSIONS_EXCEEDED") throw error;
      throw new ImageOptimizationError("OPTIMIZATION_FAILED", "Compression failed", { cause: error });
    }
  }
  if (bytes.length > MAX_STORED_BYTES) throw new ImageOptimizationError("OUTPUT_TOO_LARGE", "Output exceeds 10 MB");
  return new File([bytes], file.name, { type: file.type, lastModified: file.lastModified });
}
