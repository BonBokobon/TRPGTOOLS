import { imageOptimizationErrorCode } from "../../shared/image-optimization-error";
import { optimizePngForUpload } from "../../shared/image-optimizer";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<File>) => void) | null;
  postMessage(message: unknown): void;
};
scope.onmessage = async (event) => {
  try {
    scope.postMessage({ ok: true, file: await optimizePngForUpload(event.data) });
  } catch (error) {
    scope.postMessage({ ok: false, code: imageOptimizationErrorCode(error) });
  }
};
