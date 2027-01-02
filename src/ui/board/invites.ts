import type { RoomInvite } from "../../shared/models";
import { ApiFailure, type Api, type RoomLink } from "../images/api";
import { playerName } from "../../shared/player-name";
import { button, h } from "../characters/dom";
import { askConfirm } from "../confirm";
import { googleApi, googleEnabled } from "../google";
import { revealField } from "../login-api";

type Kind = "google" | "personal";
type Action = "reissue" | "revoke";
/** 2種類の招待の、言葉だけが違うところ。 */
const TEXT: Record<Kind, { tab: string; about: string; name: string; note: string; issued: string; change: string }> = {
  google: {
    tab: "Googleで参加", about: "1つのリンクで1人が参加できます。前から使っている人は、キャラも画像もそのままで参加します。",
    name: "渡す相手の名前（1〜40文字。初めての人の表示名になります）",
    note: "リンクに期限はありません。参加に使われたリンクは、もう変えられません。", issued: "部屋の招待を発行しました。",
    change: "今のリンクでは参加できなくなります。",
  },
  personal: {
    tab: "Googleを使わない人", about: "新しいPLを1人作り、その人だけが入れるリンクを出します。1つの部屋でだけ使えます。",
    name: "新しいPLの表示名（1〜40文字）",
    note: "新しいリンクは期限なしです。再発行・無効化してもGoogle連携は残ります。2つ目の部屋に入った人はGoogleで入るようになり、ここには出ません。",
    issued: "新しいPLの招待を発行しました。", change: "今のリンクで入室中の人はログアウトします。Google連携は残ります。",
  },
};
const FAILURES: Record<string, string> = {
  INVITE_CHANGED: "別の操作で招待が変わりました。最新の一覧を確認してください。",
  INVITE_CLAIMED: "この招待は、もう参加に使われました。最新の一覧を確認してください。",
  NOT_FOUND: "この操作はできません。ほかの部屋にも入った人の招待は、無効化だけできます。部屋を抜けた人の招待は変えられません。",
};

export function openInvites(api: Api, roomId: string, base: string) {
  // Google の設定がないサイトでは、使える本人用リンクだけを出す。
  const google = googleEnabled && googleApi === base;
  let kind: Kind = google ? "google" : "personal";
  const name = h("input", { id: "invite-name", autocomplete: "off", placeholder: "PLの表示名" });
  const nameLabel = h("label", { for: name.id });
  const about = h("p", {});
  const note = h("small", {});
  const kinds = h("div", { className: "bd-invite-kinds", role: "group", ariaLabel: "招待の種類", hidden: !google });
  const result = h("section", { className: "bd-invite-result", hidden: true });
  const notice = h("p", { role: "status" });
  const close = button("閉じる", () => dialog.close(), "ce-small");
  const submit = h("button", { type: "submit", className: "ce-primary", textContent: "招待リンクを発行" });
  const form = h("form", {}, nameLabel, h("div", { className: "bd-invite-line" }, name, submit));
  const dialog = h("dialog", { id: "invite-manager", className: "ce-dialog bd-invites", ariaLabel: "PLを招待" },
    h("div", { className: "ce-dialog-head" }, h("h2", {}, "PLを招待"), close),
    kinds, about, form, result, notice);
  dialog.onclose = () => {
    result.replaceChildren();
    dialog.remove();
  };

  function showLink(label: string, url: string) {
    if (!dialog.open || !dialog.isConnected) return;
    const field = h("input", { readOnly: true, type: "password", autocomplete: "off", value: url, ariaLabel: "招待リンク" });
    const copy = button("リンクをコピー", async () => {
      try {
        await navigator.clipboard.writeText(url);
        if (field.isConnected) notice.textContent = "コピーしました。本人にだけ渡してください。";
      } catch {
        if (!field.isConnected) return;
        field.type = "text";
        field.focus();
        field.select();
        notice.textContent = "自動でコピーできませんでした。選択したリンクを手動でコピーしてください。";
      }
    }, "ce-primary");
    // 配信や画面共有で見えないよう伏せておき、目のボタンで確かめられるようにする（夏目 2027-01-01）。
    const masked = revealField(field, "招待リンク");
    result.hidden = false;
    result.replaceChildren(h("strong", {}, label+" さんの招待リンク"),
      h("p", {}, "本人にだけ渡してください。閉じるとこのリンクは再表示できません。"),
      h("div", { className: "bd-invite-line" }, masked, copy));
    copy.focus();
  }

  const list = h("ul", { className:"bd-invite-list" });
  const refresh = button("更新", () => void run(), "ce-small");
  const panel = h("fieldset", {},
    h("div", { className:"bd-invite-line" }, h("h3", {}, "発行済みの招待"), refresh), note, list);
  dialog.appendChild(panel);
  let names: string[] = [];
  let busy = false;

  function row(id: string, displayName: string, status: string, createdAt: string, actions: Action[], send: (action: Action) => Promise<{ url?: string }>) {
    const change = async (action: Action) => {
      const verb = action==="revoke"?"無効化":"再発行";
      if (busy || !await askConfirm({ title: `${displayName}（${id.slice(0,8)}） さんの招待を${verb}しますか？`,
        body: TEXT[kind].change, cancel: "やめる", ok: verb })) return;
      if (busy || !dialog.open || !dialog.isConnected) return;
      void run(async () => {
        const changed = await send(action);
        if (changed.url) showLink(displayName,changed.url);
        notice.textContent = "招待を"+verb+"しました。";
      });
    };
    return h("li", {},
      h("div", {}, h("strong", {}, displayName), h("small", {}, status+" ・ "+new Date(createdAt).toLocaleDateString("ja-JP")+" ・ "+id.slice(0,8))),
      actions.includes("reissue") && button("再発行", () => void change("reissue"), "ce-small"),
      actions.includes("revoke") && button("無効化", () => void change("revoke"), "ce-danger ce-small"));
  }
  const personalRow = (i: RoomInvite) => row(i.id, i.displayName, {active:"有効", expired:"期限切れ", revoked:"無効"}[i.status], i.createdAt,
    i.status==="active" ? ["reissue","revoke"] : ["reissue"], action => api.changeInvite(roomId,i,action));
  const googleRow = (i: RoomLink) => row(i.id, i.displayName,
    i.status==="claimed" ? (i.claimedBy ? `参加済み（${i.claimedBy.displayName}）` : "参加済み") : i.status==="active" ? "未使用" : "無効", i.createdAt,
    i.status==="claimed" ? [] : i.status==="active" ? ["reissue","revoke"] : ["reissue"], action => api.changeRoomLink(roomId,i,action));

  async function load() {
    const rows = kind==="google" ? (await api.roomLinks(roomId)).map(i => ({ displayName: i.displayName, node: googleRow(i) }))
      : (await api.roomInvites(roomId)).map(i => ({ displayName: i.displayName, node: personalRow(i) }));
    names = rows.map(r => r.displayName);
    list.replaceChildren(...(rows.length ? rows.map(r => r.node) : [h("li", {}, "まだ招待はありません。")]));
  }

  async function run(write?: () => Promise<void>) {
    if (busy) return;
    busy = name.disabled = submit.disabled = panel.disabled = close.disabled = true;
    for (const b of Array.from(kinds.querySelectorAll("button"))) b.disabled = true;
    notice.textContent = write ? "処理しています…" : "招待を確認しています…";
    if (write) {
      result.hidden = true;
      result.replaceChildren();
    }
    try {
      if (write) {
        try { await write(); }
        catch (e) {
          notice.textContent = (e instanceof ApiFailure && FAILURES[e.code]) || "処理結果を確認できません。重ねて発行せず、一覧を確認してください。";
        }
      }
      if (!dialog.open || !dialog.isConnected) return;
      await load();
      if (!write) notice.textContent = "";
    } catch {
      list.replaceChildren();
      notice.textContent = (write ? notice.textContent+" " : "")+"一覧を取得できません。「更新」を押してください。";
      return;
    } finally {
      busy = panel.disabled = close.disabled = false;
      for (const b of Array.from(kinds.querySelectorAll("button"))) b.disabled = false;
    }
    name.disabled = submit.disabled = false;
  }

  function choose(next: Kind) {
    kind = next;
    for (const b of Array.from(kinds.querySelectorAll("button"))) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    about.textContent = TEXT[kind].about;
    nameLabel.textContent = TEXT[kind].name;
    note.textContent = TEXT[kind].note;
    result.hidden = true;
    result.replaceChildren();
    list.replaceChildren();
    void run();
  }
  for (const k of ["google","personal"] as const) {
    const b = button(TEXT[k].tab, () => { if (!busy && kind !== k) choose(k); }, "ce-small");
    b.dataset.kind = k;
    kinds.appendChild(b);
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    const label = playerName(name.value);
    if (!label) { notice.textContent = "名前を1〜40文字で入力してください。"; name.focus(); return; }
    if (names.includes(label) && !await askConfirm(kind==="google"
      ? { title: "同じ名前の招待があります。", body: "もう1つ新しく発行しますか？", cancel: "やめる", ok: "新しく発行", danger: false }
      : { title: "同じ表示名のPLがいます。", body: "別のPLを新しく作りますか？", cancel: "やめる", ok: "新しく作る", danger: false })) return;
    if (busy || !dialog.open || !dialog.isConnected) return;
    void run(async () => {
      const {url} = kind==="google" ? await api.createRoomLink(roomId,label) : await api.invitePL(roomId,label);
      name.value = "";
      showLink(label,url);
      notice.textContent = TEXT[kind].issued;
    });
  };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  document.body.appendChild(dialog);
  dialog.showModal();
  choose(kind);
}
