// マニュアルの目次・前後のリンク・このページ内・検索。目次はここだけで管理する。
// href のない項目はまだ書いていないページ。plan は実装予定（TASKS.md の番号）。
// part はほかのページの中の見出しへのリンク（前へ・次へには入れない）。
const NAV = [
  { group: null, items: [{ title: "Cheese Nan マニュアル 概要", href: "manual/index.html" }] },
  { group: "セットアップ", items: [
    { title: "はじめての方へ: PLの準備", href: "manual/setup/pl-start.html" },
    { title: "はじめての方へ: KPの準備", href: "manual/setup/kp-start.html" },
    { title: "入室する", href: "manual/setup/enter.html" },
    { title: "画面の見方・操作", href: "manual/setup/screen.html" },
    { title: "表示名の変更", href: "manual/setup/display-name.html" },
    { title: "複数の部屋を使う", plan: "4-1" },
  ] },
  { group: "PL向けの基本機能", items: [
    { title: "キャラクター作成", href: "manual/pl/character-create.html" },
    { title: "公開範囲", href: "manual/pl/character-create.html#visibility", part: true },
    { title: "いあきゃらから取り込む", href: "manual/pl/iachara.html" },
    { title: "ココフォリア形式でコピー", href: "manual/pl/ccfolia-copy.html" },
    { title: "盤面にキャラを連れてくる", href: "manual/pl/bring.html" },
    { title: "ステータスの変更", href: "manual/pl/status.html" },
    { title: "チャットと発言者", href: "manual/pl/chat.html" },
    { title: "ダイスコマンド", href: "manual/pl/dice-commands.html" },
    { title: "チャットパレット", href: "manual/pl/palette.html" },
    { title: "追加チャットパレット", href: "manual/pl/palette.html#paste", part: true },
    { title: "ノート（メモ・チェックリスト）", href: "manual/pl/notes.html" },
    { title: "ログの保存", href: "manual/pl/log-save.html" },
    { title: "立ち絵差分", plan: "4-8" },
  ] },
  { group: "KP向けの機能", items: [
    { title: "場面設定（背景・マップ）", href: "manual/kp/scene.html" },
    { title: "画像ライブラリ", href: "manual/kp/images.html" },
    { title: "駒と立ち絵", href: "manual/kp/tokens.html" },
    { title: "公開範囲設定（？？？）", href: "manual/kp/presentation.html" },
    { title: "秘匿ダイスと公開", href: "manual/kp/secret-dice.html" },
    { title: "成長チェック", href: "manual/kp/growth.html" },
    { title: "ダイス履歴", href: "manual/kp/dice-history.html" },
    { title: "チャットタブ", href: "manual/kp/chat-tabs.html" },
    { title: "ルーム変数", href: "manual/pl/dice-commands.html#variables", part: true },
    { title: "シーン", plan: "4-3" },
    { title: "シナリオテキスト", plan: "4-4" },
    { title: "スクリーンパネル・マーカーパネル", plan: "4-5" },
    { title: "カットイン", plan: "5-5" },
  ] },
  { group: "KP限定の機能", items: [
    { title: "ハンドアウト・秘匿情報", plan: "4-6" },
    { title: "セーブ・ロード", plan: "4-11" },
    { title: "部屋のデータの入出力・複製", plan: "4-12" },
  ] },
  { group: "更新情報", items: [{ title: "更新情報" }] },
  { group: "各種情報", items: [{ title: "推奨環境" }, { title: "よくある質問", href: "manual/info/faq.html" }, { title: "ライセンス表記", href: "manual/info/license.html" }] },
];
{
  const root = document.body.dataset.root ?? "";
  const here = document.body.dataset.page ?? "";
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const flat = NAV.flatMap((g) => g.items).filter((i) => i.href && !i.part);
  const item = (i) => {
    const tag = i.plan ? `<span class="tag plan">実装予定</span>` : !i.href ? `<span class="tag">準備中</span>` : "";
    return i.href
      ? `<li data-t="${esc(i.title)}"><a href="${root}${i.href}"${i.href === here ? ' aria-current="page"' : ""}>${esc(i.title)}${tag}</a></li>`
      : `<li data-t="${esc(i.title)}"><span>${esc(i.title)}${tag}</span></li>`;
  };
  const side = document.getElementById("side");
  side.innerHTML = NAV.map((g) => (g.group ? `<h2>${esc(g.group)}</h2>` : "") + `<ul>${g.items.map(item).join("")}</ul>`).join("") + `<p class="none" hidden>当てはまる項目はありません。</p>`;
  // 検索: 目次の項目名で絞り込む
  const q = document.getElementById("q");
  q?.addEventListener("input", () => {
    const k = q.value.trim();
    let shown = 0;
    side.querySelectorAll("li").forEach((li) => { const hit = !k || li.dataset.t.includes(k); li.hidden = !hit; if (hit) shown++; });
    side.querySelectorAll("h2").forEach((h) => { h.hidden = !![...h.nextElementSibling.children].every((li) => li.hidden); });
    side.querySelector(".none").hidden = shown > 0;
    if (k) document.body.classList.add("menu-open");
  });
  addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "k") { e.preventDefault(); q?.focus(); } });
  document.getElementById("menu")?.addEventListener("click", () => document.body.classList.toggle("menu-open"));
  // スマホ: 目次で選んだら閉じる（同じページの中の項目へ動くときに、目次が上に残らないように）。
  side.addEventListener("click", (e) => { if (e.target.closest("a")) document.body.classList.remove("menu-open"); });
  // スマホで目次が開いている間は、目次の外や、短くて動かない目次をなぞっても、後ろのページを動かさない（夏目 2027-01-02）。2本指の拡大は止めない。
  document.addEventListener("touchmove", (e) => {
    if (!document.body.classList.contains("menu-open") || getComputedStyle(side).position !== "fixed" || e.touches.length > 1) return;
    if (!side.contains(e.target) || side.scrollHeight <= side.clientHeight) e.preventDefault();
  }, { passive: false });
  // 前へ・次へ
  const at = flat.findIndex((i) => i.href === here);
  const pager = document.getElementById("pager");
  if (pager && at >= 0) {
    const prev = flat[at - 1], next = flat[at + 1];
    pager.innerHTML = (prev ? `<a class="prev" href="${root}${prev.href}"><small>前へ</small>${esc(prev.title)}</a>` : "")
      + (next ? `<a class="next" href="${root}${next.href}"><small>次へ</small>${esc(next.title)}</a>` : "");
  }
  // このページ内
  const toc = document.getElementById("toc");
  const heads = [...document.querySelectorAll("main h2[id], main h3[id]")];
  if (toc) toc.innerHTML = heads.length ? `<p>このページ内</p><ul>${heads.map((h) => `<li class="${h.tagName.toLowerCase()}"><a href="#${h.id}">${esc(h.textContent)}</a></li>`).join("")}</ul>` : "";
}
