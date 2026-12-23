// 入室フォームの「APIのURL」（夏目さんの指定 2026-12-23）。
// 遊ぶ人が自分で打たなくて済むように、分かるところから最初に入れておき、「詳しい設定」の中にしまう。
// 入れる順: URL の ?api= ／ 招待リンクの #invite=…&api= → ビルドのときの既定（TRPGTOOLS_API_URL）→ この端末で前に入室したときの値。
// どれもなければ「詳しい設定」を開いたままにして、ここに入れてもらう。
// キャラクター管理画面・盤面・画像ライブラリの3つの入室フォームで同じものを使う。

declare const __TRPGTOOLS_API_URL__: string | undefined;

/** この端末で前に入室したときの API の URL（秘密ではないので、タブを閉じても残す）。 */
export const LAST_API_STORAGE = "trpgtools.lastApi";

function buildDefault(): string {
  try { return typeof __TRPGTOOLS_API_URL__ === "string" ? __TRPGTOOLS_API_URL__ : ""; } catch { return ""; }
}
function readLast(): string {
  try { return localStorage.getItem(LAST_API_STORAGE) ?? ""; } catch { return ""; }
}

/** 最初に入れておく API の URL。分からなければ空。 */
export function initialApiUrl(search: string, hash: string, fallback = buildDefault(), last = readLast()): string {
  const fromQuery = new URLSearchParams(search).get("api");
  const fromHash = new URLSearchParams(hash.replace(/^#/, "")).get("api");
  return [fromQuery, fromHash, fallback, last].map((v) => (v ?? "").trim()).find((v) => v !== "") ?? "";
}

/** 入室できたときに、次に備えて覚えておく。 */
export function rememberApiUrl(base: string): void {
  try { if (base) localStorage.setItem(LAST_API_STORAGE, base); } catch { /* 保存できない設定のときは覚えない */ }
}

/**
 * 入室フォームの「APIのURL」を用意する。値を入れ、空なら「詳しい設定」を開く。
 * 空のまま「入室」を押したときも開いて、欄に移れるようにする（閉じた中の必須欄には移れないため）。
 */
export function setupApiField(input: HTMLInputElement, details: HTMLDetailsElement, value: string): void {
  input.value = value;
  details.open = value === "";
  input.addEventListener("invalid", () => { details.open = true; });
}
