import type { ImageOptimizationErrorCode } from "../../shared/image-optimization-error";

/** DOM に依存しない判定。上限は src/shared/image-optimizer.ts と src/worker/assets.ts に合わせる
 *  （optimizer を import すると画面側のバンドルに WASM が入るため、値を写している）。 */
export const MAX_STORED_BYTES = 10_000_000;
export const MAX_OPTIMIZE_INPUT_BYTES = 25 * 1024 * 1024;
export const MAX_EDGE = 8192;
export const MAX_PIXELS = 40_000_000;
export const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export interface Dimensions { width: number; height: number }
export type RejectReason = "type" | "empty" | "tooLargeNotPng" | "inputTooLarge" | "dimensions";
export type Precheck = { kind: "upload" } | { kind: "optimize" } | { kind: "reject"; reason: RejectReason };

export function readPngDimensions(header: ArrayBuffer): Dimensions | null {
  if (header.byteLength < 24) return null;
  const view = new DataView(header);
  if (view.getUint32(0) !== 0x89504e47) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function precheck(file: { type: string; size: number }, png: Dimensions | null): Precheck {
  const reject = (reason: RejectReason): Precheck => ({ kind: "reject", reason });
  if (!ACCEPTED_TYPES.includes(file.type)) return reject("type");
  if (file.size === 0) return reject("empty");
  if (png && (Math.max(png.width, png.height) > MAX_EDGE || png.width * png.height > MAX_PIXELS)) return reject("dimensions");
  if (file.size <= MAX_STORED_BYTES) return { kind: "upload" };
  if (file.type !== "image/png") return reject("tooLargeNotPng");
  if (file.size > MAX_OPTIMIZE_INPUT_BYTES) return reject("inputTooLarge");
  return { kind: "optimize" };
}

export interface FailureText { heading: string; body: string; retry: boolean }
const RESIZE = "10MB以下に縮小して選び直してください。目安は長辺2000〜3000pxです。";
const OPTIMIZE_FAILURES: Record<ImageOptimizationErrorCode, FailureText> = {
  UNSUPPORTED_FORMAT: { heading: "この形式は軽くできません", body: "自動で軽くできるのはPNGだけです。10MB以下に縮小して選び直してください。", retry: false },
  INPUT_TOO_LARGE: { heading: "ファイルが大きすぎます", body: "軽くできるPNGは約26MBまでです。縮小して選び直してください。", retry: false },
  INVALID_PNG: { heading: "PNGを読み取れません", body: "ファイルが壊れている可能性があります。書き出し直して選び直してください。", retry: false },
  DIMENSIONS_EXCEEDED: { heading: "画像が大きすぎます", body: "長辺8192px・4000万画素までです。縮小して選び直してください。", retry: false },
  OPTIMIZATION_TIMEOUT: { heading: "軽くできませんでした（時間切れ）", body: RESIZE, retry: true },
  OUTPUT_TOO_LARGE: { heading: "最適化しても10MBを超えています", body: "画質を保ったままではここまでです。長辺を小さくして書き出し直してください。", retry: false },
  OPTIMIZATION_FAILED: { heading: "軽くできませんでした", body: RESIZE, retry: true },
};
/** 知らないコードは一般的な失敗として扱う。 */
export const optimizeFailureText = (code: string): FailureText =>
  Object.prototype.hasOwnProperty.call(OPTIMIZE_FAILURES, code)
    ? OPTIMIZE_FAILURES[code as ImageOptimizationErrorCode]
    : OPTIMIZE_FAILURES.OPTIMIZATION_FAILED;

const SERVER_MESSAGES: Record<string, string> = {
  INVALID_INPUT: "入力の形式が正しくありません。キャラIDを確認してください。",
  UNAUTHENTICATED: "ログインの期限が切れました。招待リンクを開き直してください。",
  UPLOAD_TOO_LARGE: "10MBを超える画像は追加できません。",
  IMAGE_TOO_LARGE: "10MBを超える画像は追加できません。",
  UNSUPPORTED_IMAGE: "PNG / JPEG / WebP / GIF の画像を選んでください。",
  IMAGE_DIMENSIONS_INVALID: "画像が大きすぎます（長辺8192px・4000万画素まで）。",
  PLAYER_QUOTA_EXCEEDED: "ライブラリの容量がいっぱいです（1GB）。使っていない画像を削除してください。",
  ASSET_IN_USE: "キャラか盤面で使っている画像なので削除できません。外してから削除してください。",
  ASSET_STORAGE_CLEANUP_PENDING: "一覧からは削除しましたが、保存先の後片付けに失敗しました。KPに伝えてください。",
  CHARACTER_NOT_FOUND: "キャラが見つかりません。IDを確認してください。",
  CHARACTER_UPDATE_CONFLICT: "キャラか画像が変更されました。読み直してから保存してください。",
  CHARACTER_REVISION_CONFLICT: "キャラか画像が変更されました。読み直してから保存してください。",
  INVITE_INVALID: "この招待は無効か期限切れです。KPに再発行を頼んでください。",
  INVALID_TOKEN: "招待トークンを確認してください。",
  NO_ROOM_MEMBERSHIP: "指定した部屋に参加していないか、参加中の部屋がありません。",
  ASSET_NOT_FOUND: "画像が見つかりません。一覧を読み直してください。",
};
export const serverMessage = (code: string, fallback: string): string => SERVER_MESSAGES[code] ?? fallback;

export const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1000))}KB`;
