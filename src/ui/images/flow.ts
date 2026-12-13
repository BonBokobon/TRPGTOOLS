import { ImageOptimizationError } from "../../shared/image-optimization-error";
import { MAX_STORED_BYTES } from "./logic";

/** 最適化して、上限内に収まったものだけを返す。上限超えは送信前に止める。 */
export async function optimizeWithinLimit(file: File, optimize: (file: File) => Promise<File>): Promise<File> {
  const optimized = await optimize(file);
  if (optimized.size > MAX_STORED_BYTES) throw new ImageOptimizationError("OUTPUT_TOO_LARGE", "Optimized image is still too large.");
  return optimized;
}
