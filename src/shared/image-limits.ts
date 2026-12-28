export const MAX_STORED_BYTES = 10_000_000;
export const MAX_OPTIMIZE_INPUT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_EDGE = 8192;
export const MAX_PIXELS = 40_000_000;
export const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const needsCompression = (file: { type: string; size: number }) =>
  file.size > 3_000_000 && file.type !== "image/webp";
