// 入室フォームの「APIのURL」（夏目さんの指定 2026-12-23）。
// 遊ぶ人が自分で打たなくて済むように、分かるところから最初に入れておき、「詳しい設定」の中にしまう。
// 入れる順: URL の ?api= ／ 招待リンクの #invite=…&api= → ビルドのときの既定（TRPGTOOLS_API_URL）→ この端末で前に入室したときの値。
// リンクから来た値がビルドの既定・前に入室した値と違うオリジンなら、欄を開いて見せる（招待トークンを送る先なので）。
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

export interface InitialApi {
  value: string;
  /**
   * 招待リンクや URL から来た値で、ビルドの既定とも前に入室した値とも違うもの。
   * 書き換えたリンクで招待トークンを別のサーバーへ送らせないように、「詳しい設定」を開いて見せる（ぼんさんのレビュー #95）。
   */
  fromLink: boolean;
}

const origin = (url: string) => { try { return new URL(url).origin; } catch { return null; } };

/** 最初に入れておく API の URL。分からなければ空。 */
export function initialApiUrl(search: string, hash: string, fallback = buildDefault(), last = readLast()): InitialApi {
  const fromQuery = (new URLSearchParams(search).get("api") ?? "").trim();
  const fromHash = (new URLSearchParams(hash.replace(/^#/, "")).get("api") ?? "").trim();
  const known = [fallback, last].map((v) => (v ?? "").trim()).filter((v) => v !== "");
  const link = fromQuery || fromHash;
  if (link) {
    const trusted = known.some((k) => origin(k) !== null && origin(k) === origin(link));
    return { value: link, fromLink: !trusted };
  }
  return { value: known[0] ?? "", fromLink: false };
}

/** 入室できたときに、次に備えて覚えておく。 */
export function rememberApiUrl(base: string): void {
  try { if (base) localStorage.setItem(LAST_API_STORAGE, base); } catch { /* 保存できない設定のときは覚えない */ }
}

/**
 * 入室フォームの「APIのURL」を用意する。値を入れ、空なら「詳しい設定」を開く。
 * 招待リンクから来た見慣れない値のときも開いて、確かめてもらう一言を添える。
 * 空のまま「入室」を押したときも開いて、欄に移れるようにする（閉じた中の必須欄には移れないため）。
 */
export function setupApiField(input: HTMLInputElement, details: HTMLDetailsElement, initial: InitialApi): void {
  input.value = initial.value;
  details.open = initial.value === "" || initial.fromLink;
  let note = details.querySelector<HTMLElement>(".api-link-note");
  if (initial.fromLink) {
    if (!note) {
      note = document.createElement("p");
      note.className = "ce-hint api-link-note";
      details.appendChild(note);
    }
    note.textContent = "招待リンクに書かれていたURLです。KPから聞いたURLと同じか確かめてから入室してください。";
  } else note?.remove();
  input.addEventListener("invalid", () => { details.open = true; });
}

/**
 * 伏せ字の欄の目のマーク（夏目 12-28、見直し7-3）。押すたびに中身を見せる・隠すを切り替える。
 * 入室を押したときは隠す形に戻す。
 */
export function setupReveal(input: HTMLInputElement, toggle: HTMLButtonElement | null, what = "入力した内容") {
  if (!toggle) return { hide() {} };
  const set = (shown: boolean) => {
    input.type = shown ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(shown));
    const label = `${what}を${shown ? "隠す" : "表示"}`;
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
  };
  toggle.onclick = () => { set(input.type === "password"); input.focus(); };
  // 入室を押したら隠す形に戻す（退出して戻ったときに中身が見えたままにならない）。
  input.form?.addEventListener("submit", () => set(false));
  set(false);
  return { hide: () => set(false) };
}

/** 伏せ字の欄と目のマークの組を、画面のコードから作る（入室画面の HTML と同じ形）。 */
export function revealField(input: HTMLInputElement, what?: string): HTMLSpanElement {
  const box = document.createElement("span");
  box.className = "login-secret";
  const eye = document.createElement("button");
  eye.type = "button";
  eye.className = "ce-small login-reveal";
  eye.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  box.appendChild(input);
  box.appendChild(eye);
  setupReveal(input, eye, what);
  return box;
}
