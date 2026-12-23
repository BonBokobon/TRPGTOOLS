import { initialApiUrl, rememberApiUrl, setupApiField } from "../login-api";
import { ApiFailure, consumeInvite, createApi } from "./api";
import { serverMessage } from "./logic";
import { createLock } from "./lock";
import "./picker.css";
import { createImagePicker } from "./picker";
import { createPortrait, type Portrait } from "./portrait";
import { createPortraitView } from "./portrait-view";
import { createUrlCache } from "./url-cache";

const byId = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
/** タブを閉じると消える。招待トークンは保存しない。 */
const SESSION_KEY = "trpgtools.images.session";
let close: (() => void) | null = null;

function showLogin(text: string) {
  close?.();
  close = null;
  sessionStorage.removeItem(SESSION_KEY);
  byId("app").hidden = true;
  byId("login").hidden = false;
  byId("message").textContent = text;
}

async function open(base: string, session: string) {
  let expired = false;
  const api = createApi(base, session, () => {
    expired = true;
    showLogin(serverMessage("UNAUTHENTICATED", ""));
  });
  try {
    const identity = await api.session();
    byId("who").textContent = `${identity.player.displayName}（部屋ID：${identity.roomId}）`;
  } catch (error) {
    if (!expired) {
      byId("message").textContent = `確認できません。${error instanceof Error ? error.message : ""} 再読み込みしてください。`;
    }
    return;
  }
  byId("login").hidden = true;
  byId("app").hidden = false;

  const lock = createLock();
  const urls = createUrlCache(api.content);
  let portrait: Portrait;
  const view = createPortraitView(urls, () => portrait);
  let picker: ReturnType<typeof createImagePicker> | null = null;
  const render = () => { view.render(portrait.state, lock.busy); picker?.sync(); };
  portrait = createPortrait(api, lock, render);
  lock.subscribe(render);
  picker = createImagePicker(byId("picker"), {
    api, urls, lock,
    canSelect: () => portrait.canSave(),
    onSelect: (asset) => void portrait.save(asset.id),
  });
  render();
  const character = byId("character-id").value;
  if (character) void portrait.load(character);
  close = () => { picker?.destroy(); byId("character-id").value = ""; };
}

// 招待トークンはフラグメントから受け取り、すぐ URL から消す。
const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
setupApiField(byId<HTMLInputElement>("api"), byId<HTMLDetailsElement>("api-field"), initialApiUrl(location.search, location.hash));
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
const query = new URLSearchParams(location.search);
byId("character-id").value = query.get("character") ?? "";
byId("room").value = query.get("room") ?? "";

byId<HTMLFormElement>("login").onsubmit = async (event) => {
  event.preventDefault();
  const submit = byId<HTMLButtonElement>("enter");
  if (submit.disabled) return;
  submit.disabled = true;
  const base = byId("api").value.replace(/\/$/, "");
  byId("message").textContent = "確認しています…";
  try {
    const { sessionToken } = await consumeInvite(base, byId("token").value.trim(), byId("room").value.trim() || undefined);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: base, session: sessionToken }));
    rememberApiUrl(base);
    byId("token").value = "";
    byId("message").textContent = "";
    await open(base, sessionToken);
  } catch (error) {
    const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "もう一度お試しください。");
    if (failure.code === "ROOM_REQUIRED") {
      byId<HTMLDetailsElement>("room-field").open = true;
      byId("message").textContent = byId("room").value.trim()
        ? "その部屋には参加していません。部屋IDを確認してください。"
        : "参加している部屋が複数あります。部屋IDを入力して、もう一度「入室」を押してください（KPに確認）。";
      byId("room").focus();
    } else {
      byId("message").textContent = `入室できません。${serverMessage(failure.code, failure.message)}`;
    }
  } finally {
    submit.disabled = false;
  }
};
byId<HTMLButtonElement>("logout").onclick = () => showLogin("退出しました。");

if (byId("room").value) byId<HTMLDetailsElement>("room-field").open = true;
if (invite) {
  // 新しい招待を開いたときは、前のログインを引き継がない。
  sessionStorage.removeItem(SESSION_KEY);
  byId("token").value = invite;
}
try {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { api: string; session: string } | null;
  if (saved) void open(saved.api, saved.session);
} catch {
  sessionStorage.removeItem(SESSION_KEY);
}
