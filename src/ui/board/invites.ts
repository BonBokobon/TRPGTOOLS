import type { RoomInvite } from "../../shared/models";
import { ApiFailure } from "../images/api";
import { playerName } from "../../shared/player-name";
import { button, h } from "../characters/dom";
import { askConfirm } from "../confirm";
import { revealField } from "../login-api";
import type { Api } from "../images/api";

export function openInvites(api: Api, roomId: string) {
  const name = h("input", { id: "invite-name", autocomplete: "off", placeholder: "PLの表示名" });
  const result = h("section", { className: "bd-invite-result", hidden: true });
  const notice = h("p", { role: "status" });
  const close = button("閉じる", () => dialog.close(), "ce-small");
  const submit = h("button", { type: "submit", className: "ce-primary", textContent: "招待リンクを発行" });
  const form = h("form", {}, h("label", { for: name.id }, "新しいPLの表示名（1〜40文字）"),
    h("div", { className: "bd-invite-line" }, name, submit));
  const dialog = h("dialog", { id: "invite-manager", className: "ce-dialog bd-invites", ariaLabel: "PLを招待" },
    h("div", { className: "ce-dialog-head" }, h("h2", {}, "PLを招待"), close),
    form, result, notice);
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
    h("div", { className:"bd-invite-line" }, h("h3", {}, "発行済みの招待"), refresh),
    h("small", {}, "新しいリンクは期限なしです。再発行・無効化してもGoogle連携は残ります。"), list);
  dialog.appendChild(panel);
  let invites: RoomInvite[] = [];
  let busy = false;
  function row(invite: RoomInvite) {
    const status = {active:"有効", expired:"期限切れ", revoked:"無効"}[invite.status];
    const label = invite.displayName + "（" + invite.id.slice(0,8) + "）";
    const change = async (action: "reissue"|"revoke") => {
      const verb = action==="revoke"?"無効化":"再発行";
      if (busy || !await askConfirm({ title: label+" さんの招待を"+verb+"しますか？",
        body: "今のリンクで入室中の人はログアウトします。Google連携は残ります。", cancel: "やめる", ok: verb })) return;
      if (busy || !dialog.open || !dialog.isConnected) return;
      void run(async () => {
        const changed = await api.changeInvite(invite,action);
        if (changed.url) showLink(invite.displayName,changed.url);
        notice.textContent = "招待を"+verb+"しました。";
      });
    };
    return h("li", {},
      h("div", {}, h("strong", {}, invite.displayName), h("small", {}, status+" ・ "+new Date(invite.createdAt).toLocaleDateString("ja-JP")+" ・ "+invite.id.slice(0,8))),
      button("再発行", () => void change("reissue"), "ce-small"),
      invite.status==="active" && button("無効化", () => void change("revoke"), "ce-danger ce-small"));
  }

  async function run(write?: () => Promise<void>) {
    if (busy) return;
    busy = name.disabled = submit.disabled = panel.disabled = close.disabled = true;
    notice.textContent = write ? "処理しています…" : "招待を確認しています…";
    if (write) {
      result.hidden = true;
      result.replaceChildren();
    }
    try {
      if (write) {
        try { await write(); }
        catch (e) {
          notice.textContent = e instanceof ApiFailure && e.code==="INVITE_CHANGED"
            ? "別の操作で招待が変わりました。最新の一覧を確認してください。"
            : "処理結果を確認できません。重ねて発行せず、一覧を確認してください。";
        }
      }
      if (!dialog.open || !dialog.isConnected) return;
      invites = await api.roomInvites(roomId);
      list.replaceChildren(...(invites.length ? invites.map(row) : [h("li", {}, "まだ招待はありません。")]));
      if (!write) notice.textContent = "";
    } catch {
      list.replaceChildren();
      notice.textContent = (write ? notice.textContent+" " : "")+"一覧を取得できません。「更新」を押してください。";
      return;
    } finally {
      busy = panel.disabled = close.disabled = false;
    }
    name.disabled = submit.disabled = false;
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    const label = playerName(name.value);
    if (!label) { notice.textContent = "表示名を1〜40文字で入力してください。"; name.focus(); return; }
    if (invites.some(i=>i.displayName===label) &&
      !await askConfirm({ title: "同じ表示名のPLがいます。", body: "別のPLを新しく作りますか？", cancel: "やめる", ok: "新しく作る", danger: false })) return;
    if (busy || !dialog.open || !dialog.isConnected) return;
    void run(async () => {
      const {url} = await api.invitePL(roomId,label);
      name.value = "";
      showLink(label,url);
      notice.textContent = "新しいPLの招待を発行しました。";
    });
  };
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  document.body.appendChild(dialog);
  dialog.showModal();
  void run();
}
