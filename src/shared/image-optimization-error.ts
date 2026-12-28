export type ImageOptimizationErrorCode =
  | "UNSUPPORTED_FORMAT"
  | "INPUT_TOO_LARGE"
  | "INVALID_PNG"
  | "METADATA_UNREADABLE"
  | "DIMENSIONS_EXCEEDED"
  | "OPTIMIZATION_TIMEOUT"
  | "OUTPUT_TOO_LARGE"
  | "OPTIMIZATION_FAILED";

export class ImageOptimizationError extends Error {
  constructor(readonly code: ImageOptimizationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ImageOptimizationError";
  }
}

export function imageOptimizationErrorCode(error: unknown): ImageOptimizationErrorCode {
  if (error instanceof ImageOptimizationError) return error.code;
  return "OPTIMIZATION_FAILED";
}
