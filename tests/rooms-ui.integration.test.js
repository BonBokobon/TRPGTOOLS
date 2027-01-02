import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { generateKeyPair, SignJWT } from "jose";
import { JSDOM } from "jsdom";
import { Miniflare } from "miniflare";
import { afterEach, expect, it, vi } from "vitest";
import * as googleId from "../src/worker/google-id";
import { RoomHub } from "../src/worker/room-hub";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

// 複数部屋の画面（TASKS 4-1）。画面・Worker・D1・部屋ごとの RoomHub は本物で、
// 置き換えるのは WebSocket の通り道、ページの移動、Google のボタンと公開鍵だけ。実際の Google とは通信しない。
const base = "https://app.example.test";
const SESSION = "trpgtools.images.session";
const PAGES = { "/index.html": ["index.html", "src/ui/top.ts"],
  ...Object.fromEntries(["rooms", "board", "characters"].map(n => [`/images/${n}.html`, [`src/ui/${n}/${n}.html`, `src/ui/${n}/${n}.ts`]])),
  "/images/images.html": ["src/ui/images/images.html", "src/ui/images/main.ts"] };
const bundles = new Map();
function bundle(entry) {
  if (!bundles.has(entry)) bundles.set(entry, buildSync({ entryPoints: [entry], bundle: true, write: false, outdir: "dist", format: "iife",
    loader: { ".css": "empty", ".webp": "dataurl", ".mp3": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".wasm": "dataurl" }, logLevel: "silent",
    // jsdom はページを移れないので、移動先だけ受け取って harness が新しいページを開く。
    define: { "location.assign": "__go", "location.replace": "__go", "location.reload": "__reload",
      __TRPGTOOLS_API_URL__: JSON.stringify(base), __GOOGLE_CLIENT_ID__: '"test-client"' } }).outputFiles[0].text);
  return bundles.get(entry);
}
afterEach(() => vi.restoreAllMocks());

async function withSite(run) {
  const mf = new Miniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: { DB: "rooms-ui" } });
  const tabs = [], errors = [], pending = new Set(), requests = [];
  const track = task => { pending.add(task); const done = () => pending.delete(task); task.then(done, done); return task; };
  const wait = fn => vi.waitFor(() => { if (errors.length) throw errors[0]; fn(); }, { timeout: 8000, interval: 20 });
  try {
    const DB = await mf.getD1Database("DB");
    await applyMigrations(DB);
    const env = { DB, APP_ORIGIN: base, SESSION_SECRET: "rooms-ui-session", BOOTSTRAP_SECRET: "rooms-ui-bootstrap", GOOGLE_CLIENT_ID: "test-client", GOOGLE_KP_EMAIL: "owner@gmail.com" };
    const keys = await generateKeyPair("RS256");
    const verify = googleId.verifyGoogleId;
    vi.spyOn(googleId, "verifyGoogleId").mockImplementation((jwt, client) => verify(jwt, client, async () => keys.publicKey));
    const hubs = new Map();
    const hubOf = roomId => {
      if (!hubs.has(roomId)) {
        const sockets = new Set();
        hubs.set(roomId, { sockets, hub: new RoomHub({ getWebSockets: () => [...sockets], storage: { get: async () => undefined, put: async () => {}, getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {}, deleteAll: async () => {} } }, env) });
      }
      return hubs.get(roomId);
    };
    env.ROOM_HUB = { idFromName: x => x, get: id => ({ fetch: (url, init) => hubOf(id).hub.fetch(new Request(url, init)) }) };
    const fetch = (url, init = {}) => {
      requests.push({ url: String(url), body: init.body });
      const headers = new Headers(init.headers);
      headers.set("Origin", base);
      const { signal: _signal, ...rest } = init;
      return track(worker.fetch(new Request(new URL(url, base), { ...rest, headers }), env, { waitUntil: track }));
    };
    const api = async (path, token, method = "GET", body) => {
      const response = await fetch(path, { method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return response.json();
    };
    const boot = await fetch("/api/bootstrap", { method: "POST", headers: { "x-bootstrap-secret": env.BOOTSTRAP_SECRET, "content-type": "application/json" }, body: JSON.stringify({ roomName: "部屋A", displayName: "主催" }) });
    const { data: { identity: owner } } = await boot.json();
    const sign = (nonce, sub) => new SignJWT({ nonce, sub, email: sub + "@gmail.com", email_verified: true, aud: "test-client", iss: "https://accounts.google.com" })
      .setProtectedHeader({ alg: "RS256" }).setIssuedAt().setExpirationTime("3m").sign(keys.privateKey);
    /** 画面を通さずに Google でログインした、本物のトークン。 */
    async function login(sub, invite) {
      const nonce = (await api("/api/google/login", null, "POST", { challenge: true })).data.nonce;
      const result = await api("/api/google/login", null, "POST", { credential: await sign(nonce, sub), ...(invite ? { invite } : {}) });
      return { token: result.data.sessionToken, playerId: result.data.identity.player.id };
    }

    /** localStorage を分け合うブラウザ。sessionStorage はタブごと。 */
    function browser() {
      const shared = new JSDOM("", { url: base }).window.localStorage;
      return { tab(path, session) {
        let store = session ? { [SESSION]: JSON.stringify({ api: base, session: session.token }) } : {};
        const sockets = [];
        let dom = null, google = null;
        const tab = Object.defineProperties(selector => dom.window.document.querySelector(selector), Object.getOwnPropertyDescriptors({
          sockets, history: [], drawn: 0,
          get w() { return dom.window; }, get url() { return tab.history.at(-1); },
          get room() { return new URL(dom.window.location.href).searchParams.get("room"); },
          get path() { return new URL(tab.url).pathname.split("/").at(-1); },
          get api() { return JSON.parse(dom.window.sessionStorage.getItem(SESSION) ?? "null")?.session; },
          all: selector => [...dom.window.document.querySelectorAll(selector)],
          press(label, within = "body") {
            const button = tab.all(`${within} button`).find(b => (b.getAttribute("aria-label") ?? b.textContent) === label && !b.closest("[hidden]"));
            expect(button, label).toBeTruthy();
            button.click();
          },
          type(selector, value) { const input = tab(selector); input.value = value; input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); },
          submit(selector) { tab(selector).dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); },
          follow(selector) { tab.go(tab(selector).getAttribute("href")); },
          /** Google のアカウントを選ぶ。 */
          async pick(sub) { const { nonce, callback } = google; await callback({ credential: await sign(nonce, sub) }); },
          async buttonDrawn(count) { await wait(() => expect(tab.drawn).toBe(count)); },
          go(target) {
            const next = new URL(target, tab.url ?? base + "/").href;
            if (dom) store = { ...dom.window.sessionStorage };
            for (const s of sockets.splice(0)) s.drop();
            tab.history.push(next);
            tab.drawn = 0;
            google = null;
            const old = dom;
            load(next);
            // 移る前の画面の残りの処理が終わるまで、窓は残しておく。
            if (old) old.window.document.body.replaceChildren();
          },
        }));
        function load(url) {
          const [file, entry] = PAGES[new URL(url).pathname];
          dom = new JSDOM(readFileSync(file, "utf8").replace(/<script(?! type="module")[\s\S]*?<\/script>/g, ""), { url, runScripts: "outside-only", pretendToBeVisual: true });
          const w = dom.window, mine = dom;
          const go = target => { if (dom === mine) queueMicrotask(() => { if (dom === mine) tab.go(target); }); };
          class LocalSocket {
            static OPEN = 1;
            readyState = 1;
            constructor(url) {
              const roomId = decodeURIComponent(String(url).match(/rooms\/([^/]+)\//)[1]);
              const claims = JSON.parse(Buffer.from(JSON.parse(w.sessionStorage.getItem(SESSION)).session.split(".")[1], "base64url").toString());
              const { hub, sockets: peers } = hubOf(roomId);
              this.roomId = roomId; this.hub = hub; this.peers = peers; this.sent = [];
              sockets.push(this);
              track((async () => {
                const role = await DB.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?").bind(roomId, claims.sub).first("role");
                this.peer = { deserializeAttachment: () => ({ v: 2, roomId, playerId: claims.sub, role, inviteId: claims.inviteId ?? null }),
                  send: data => { if (this.readyState === 1) this.onmessage?.({ data }); }, close: code => this.close(code) };
                const room = await hub.getRoom(roomId);
                const state = await hub.snapshot(room, claims.sub, role);
                if (this.readyState !== 1) return;
                peers.add(this.peer);
                this.peer.send(JSON.stringify({ type: "room:snapshot", revision: room.revision, state }));
              })().catch(e => errors.push(e)));
            }
            send(data) { this.sent.push(JSON.parse(data)); track(this.hub.webSocketMessage(this.peer, data).catch(e => errors.push(e))); }
            drop() { this.readyState = 3; this.peers.delete(this.peer); }
            close(code = 1000) { if (this.readyState === 3) return; this.drop(); this.onclose?.({ code }); }
          }
          Object.defineProperty(w, "localStorage", { value: shared });
          Object.assign(w, { IntersectionObserver: class { observe() {} disconnect() {} },
            // 移ったあとのページには返事を渡さない（ブラウザと同じ）。
            fetch: (...args) => fetch(...args).then(x => dom === mine ? x : new Promise(() => {})), AbortController, WebSocket: LocalSocket, structuredClone, scrollTo: () => {}, TextEncoder, TextDecoder, Worker: class { postMessage() {} terminate() {} }, __go: go, __reload: () => go(w.location.href) });
          w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
          w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
          Object.defineProperty(w.navigator, "clipboard", { value: { writeText: async value => { tab.copied = value; } } });
          const append = w.document.head.appendChild.bind(w.document.head);
          w.document.head.appendChild = node => { const r = append(node); if (node.src === "https://accounts.google.com/gsi/client") queueMicrotask(() => node.onload?.()); return r; };
          w.google = { accounts: { id: { initialize: options => { google = options; }, renderButton: () => { tab.drawn++; } } } };
          for (const [k, v] of Object.entries(store)) w.sessionStorage.setItem(k, v);
          w.eval(bundle(entry));
          // 読み込んだときにフラグメントの招待を消しているか。
          tab.hash = w.location.hash;
        }
        tabs.push({ stop() { const last = dom; dom = null; for (const s of sockets.splice(0)) s.drop(); return () => last.window.close(); } });
        tab.go(path);
        return tab;
      } };
    }
    /** 部屋一覧に出ている部屋の名前。 */
    const names = tab => tab.all("#rooms-list b").map(b => b.textContent);
    const listed = (tab, expected) => wait(() => { expect(tab.path).toBe("rooms.html"); expect(tab("#app").hidden).toBe(false); expect(names(tab)).toEqual(expected); });
    const entered = (tab, roomId) => wait(() => { expect(tab.path).toBe("board.html"); expect(tab.room).toBe(roomId); expect(tab.sockets.map(s => s.roomId)).toEqual([roomId]); expect(tab("#speaker").placeholder).not.toBe(""); });
    const roomInvite = async (token, roomId, displayName = "ゲスト") => new URL((await api(`/api/rooms/${roomId}/room-invites`, token, "POST", { displayName })).data.url).hash;
    const personal = async (token, roomId, displayName = "前からのPL") => new URL((await api(`/api/rooms/${roomId}/invites`, token, "POST", { role: "player", displayName })).data.url).hash;
    const kp = await login("owner");
    await run({ DB, api, wait, browser, login, names, listed, entered, roomInvite, personal, requests, kp, roomA: owner.roomId, hubOf,
      createRoom: async (token, name) => (await api("/api/rooms", token, "POST", { name })).data.id, tokenOf: hash => new URLSearchParams(hash.slice(1)).get("invite") });
  } finally {
    const close = tabs.map(t => t.stop()); // これより後の返事は画面に渡さない
    while (pending.size) await Promise.allSettled([...pending]);
    await new Promise(resolve => setTimeout(resolve, 20));
    for (const f of close) f();
    while (pending.size) await Promise.allSettled([...pending]);
    await mf.dispose();
  }
  expect(errors).toEqual([]);
}

it("はじめての人は部屋の招待とGoogleで登録して参加し、次からは部屋一覧の「入る」で入る", () => withSite(async ({ api, wait, browser, listed, entered, roomInvite, requests, kp, roomA, tokenOf, DB }) => {
  const hash = await roomInvite(kp.token, roomA);
  const tab = browser().tab("/images/rooms.html" + hash);
  // 招待はすぐアドレスから消え、どこにも保存しない。
  expect(tab.hash).toBe("");
  expect(tab("#join").hidden).toBe(false);
  expect(tab("#login").hidden).toBe(true);
  expect(tab.w.sessionStorage.length + tab.w.localStorage.length).toBe(0);
  // 登録をあとから直せないので、どちらの人かを選ぶまでGoogleのボタンは出さない。
  expect(tab.drawn).toBe(0);
  tab("#join-body .rm-choice").click();
  await tab.buttonDrawn(1);
  await tab.pick("guest");
  await entered(tab, roomA);
  expect(tab.w.location.hash).toBe("");
  const logins = requests.filter(r => r.url.endsWith("/api/google/login")).slice(-2).map(r => Object.keys(JSON.parse(r.body)));
  expect(logins).toEqual([["challenge"], ["credential", "invite"]]);
  expect(requests.some(r => r.url.includes(tokenOf(hash)))).toBe(false);
  expect(requests.filter(r => r.url.endsWith("/api/rooms/join"))).toHaveLength(1);
  expect(tab("#room-name").textContent).toBe("部屋A");
  expect(tab("#room-leave").hidden).toBe(false);
  expect(tab("#room-delete").hidden).toBe(true);
  expect(tab("#invite-open").hidden).toBe(true);
  expect(await DB.prepare("SELECT count(*) n FROM players").first("n")).toBe(2);

  tab.follow("#rooms-link");
  await listed(tab, ["部屋A"]);
  expect(tab("#rooms-list small").textContent).toContain("PLとして参加 ・ KP: 主催");
  tab.press("部屋Aに入る");
  await entered(tab, roomA);

  // 使われた招待を別の人が開くと、登録できなかったことを伝え、ログインを残さない。
  const late = browser().tab("/images/rooms.html" + hash);
  late("#join-body .rm-choice").click();
  await late.buttonDrawn(1);
  await late.pick("stranger");
  expect(late("#join-message").textContent).toContain("登録できませんでした");
  expect(late.api).toBeUndefined();
  expect((await api("/api/rooms", tab.api)).data).toHaveLength(1);
}), 30000);

it("同じ人がAではPL、BではKP。役割は部屋ごとに決め、送信先と書きかけを部屋をまたいで持ち込まない", () => withSite(async ({ browser, login, listed, entered, roomInvite, kp, roomA, tokenOf, wait, createRoom, DB }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const tab = browser().tab("/images/rooms.html", guest);
  await listed(tab, ["部屋A"]);
  tab.type("#create-name", "  ");
  tab.submit("#create");
  expect(tab("#rooms-error").textContent).toContain("1〜40文字");
  tab.type("#create-name", " 部屋B ");
  tab.submit("#create");
  await wait(() => expect(tab.path).toBe("board.html"));
  const roomB = tab.room;
  expect(roomB).not.toBe(roomA);
  await entered(tab, roomB);
  expect(tab("#room-name").textContent).toBe("部屋B");
  // player.isKp ではなく、この部屋の role で決まる。
  expect(tab("#invite-open").hidden).toBe(false);
  expect(tab("#room-delete").hidden).toBe(false);
  expect(tab("#room-leave").hidden).toBe(true);
  tab.type("#text", "Bの書きかけ");

  tab.follow("#rooms-link");
  await wait(() => expect(tab.all("#rooms-list small").map(x => x.textContent.split(" ・ ")[0]).sort()).toEqual(["PLとして参加", "あなたがKP"].sort()));
  tab.press("部屋Aに入る");
  await entered(tab, roomA);
  expect(tab("#text").value).toBe("");
  expect(tab("#invite-open").hidden).toBe(true);
  tab.type("#text", "Aだけの発言");
  await wait(() => expect(tab("#send").disabled).toBe(false));
  tab("#send").click();
  await wait(() => expect(tab("#log").textContent).toContain("Aだけの発言"));
  const logs = await DB.prepare("SELECT DISTINCT room_id FROM room_logs WHERE text LIKE '%Aだけの発言%'").all().catch(() => null);
  if (logs) expect(logs.results).toEqual([{ room_id: roomA }]);
  // ほかの画面へ移っても同じ部屋のまま。
  expect(tab('a[href^="characters.html"]').getAttribute("href")).toBe("characters.html?room=" + roomA);
  tab.follow('a[href^="characters.html"]');
  await wait(() => expect(tab("#app").hidden).toBe(false));
  expect(tab('a[href^="board.html"]').getAttribute("href")).toBe("board.html?room=" + roomA);

  // 部屋が2つあるときは、URLに部屋がなければ勝手に選ばず部屋一覧へ移る。
  tab.go("/images/board.html");
  await wait(() => expect(tab.path).toBe("rooms.html"));
  expect(tab.sockets).toHaveLength(0);
  await wait(() => expect(tab.all("#rooms-list li")).toHaveLength(2));
}), 30000);

it("2つのタブで別の部屋を開き、片方で抜けてももう片方は続く。抜けた部屋へは「入る」でだけ戻る", () => withSite(async ({ browser, login, listed, entered, roomInvite, kp, roomA, tokenOf, wait, createRoom, requests }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const roomB = await createRoom(guest.token, "部屋B");
  const window = browser();
  const a = window.tab("/images/board.html?room=" + roomA, guest), b = window.tab("/images/board.html?room=" + roomB, guest), also = window.tab("/images/board.html?room=" + roomA, guest);
  await entered(a, roomA); await entered(b, roomB); await entered(also, roomA);
  a("#room-leave").click();
  expect(a(".ce-confirm").textContent).toContain("「部屋A」を抜けますか？");
  expect(a(".ce-confirm").textContent).not.toContain("再発行できず"); // Googleで戻れる人には出さない
  a.press("やめる", ".ce-confirm");
  expect(a.path).toBe("board.html");
  a("#room-leave").click();
  a.press("部屋を抜ける", ".ce-confirm");
  await wait(() => expect(a.path).toBe("rooms.html"));
  await wait(() => expect(a.all("#rooms-list li")).toHaveLength(2)); // 抜けた部屋も同じ表示で残る
  expect(a("#rooms-notice").textContent).toContain("部屋を抜けました");
  // 同じ部屋のほかのタブは、接続だけ終えて一覧へ。ログインは残る。
  await wait(() => expect(also.path).toBe("rooms.html"));
  expect(also("#rooms-notice").textContent).toContain("部屋との接続が終わりました");
  expect(also.api).toBe(guest.token);
  // 別の部屋のタブはそのまま発言できる。
  expect(b.path).toBe("board.html");
  expect(b.sockets[0].readyState).toBe(1);
  expect(b.w.localStorage.length === 0 || !JSON.stringify({ ...b.w.localStorage }).includes("google.logout")).toBe(true);

  // 直接開いても、再読み込みしても、勝手には戻らない。
  const entersBefore = requests.filter(r => r.url.endsWith("/enter")).length;
  also.go("/images/board.html?room=" + roomA);
  await wait(() => expect(also.path).toBe("rooms.html"));
  expect(also("#rooms-notice").textContent).toContain("その部屋には入れませんでした");
  expect(also.sockets).toHaveLength(0);
  expect(also.api).toBe(guest.token);
  also.go("/images/characters.html?room=" + roomA); // キャラ庫は部屋なしで使える
  await wait(() => expect(also("#app").hidden).toBe(false));
  expect(also.w.location.search).toBe("");
  expect(also('.ce-nav a[href^="board.html"]').hidden).toBe(true);
  expect(requests.filter(r => r.url.endsWith("/enter"))).toHaveLength(entersBefore);

  await wait(() => expect(a.all("#rooms-list button").every(x => !x.disabled)).toBe(true));
  a.press("部屋Aに入る");
  await entered(a, roomA);
}), 30000);

it("KPは部屋を削除でき、参加者は一覧へ移る。期限までは元に戻せる", () => withSite(async ({ browser, login, entered, roomInvite, kp, roomA, tokenOf, wait, listed, DB }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const host = browser().tab("/images/board.html?room=" + roomA, kp), pl = browser().tab("/images/board.html?room=" + roomA, guest);
  await entered(host, roomA); await entered(pl, roomA);
  host("#room-delete").click();
  expect(host(".ce-confirm").textContent).toContain("30日");
  host.press("部屋を削除", ".ce-confirm");
  await wait(() => expect(host.path).toBe("rooms.html"));
  await wait(() => expect(host.all("#deleted-list li")).toHaveLength(1));
  expect(host("#rooms-notice").textContent).toContain("部屋を削除しました");
  expect(host("#deleted-list").textContent).toContain("まで戻せます");
  expect(host("#rooms-empty").hidden).toBe(false);
  await wait(() => { expect(pl.path).toBe("rooms.html"); expect(pl("#rooms-empty").hidden).toBe(false); });
  expect(pl("#rooms-empty").textContent).toContain("招待リンク");
  expect(pl.api).toBe(guest.token);
  expect(pl("#deleted").hidden).toBe(true);
  // 部屋がなくても、キャラ庫と画像は開ける。部屋の接続は作らない。
  for (const page of ["characters", "images"]) {
    pl.go(`/images/${page}.html`);
    await wait(() => expect(pl("#app").hidden).toBe(false));
    expect(pl.sockets).toHaveLength(0);
  }
  host.press("部屋Aを元に戻す");
  await listed(host, ["部屋A"]);
  expect(host("#rooms-notice").textContent).toBe("「部屋A」を元に戻しました。");
  await wait(() => expect(host("#deleted").hidden).toBe(true));
  expect(await DB.prepare("SELECT count(*) n FROM room_players").first("n")).toBe(2);
}), 30000);

it("本人用のリンクで遊んでいた人は、先に連携してから参加し、別の人として登録されない", () => withSite(async ({ browser, api, createRoom, entered, roomInvite, personal, kp, roomA, tokenOf, wait, DB }) => {
  const old = await personal(kp.token, roomA);
  const { data } = await api("/api/invites/consume", null, "POST", { token: tokenOf(old) });
  const roomB = await createRoom(kp.token, "部屋B");
  const invite = await roomInvite(kp.token, roomB);
  const players = () => DB.prepare("SELECT count(*) n FROM players").first("n");
  const before = await players();
  const tab = browser().tab("/images/rooms.html" + invite);
  tab.all("#join-body .rm-choice")[1].click();
  expect(tab("#join-token").type).toBe("password");
  tab.type("#join-token", base + "/" + invite); // 部屋の招待を貼り違えたとき
  tab.submit("#join-body form");
  await wait(() => expect(tab("#join-message").textContent).toContain("これは部屋の招待です"));
  tab.type("#join-token", base + "/" + old);
  tab.submit("#join-body form");
  await tab.buttonDrawn(1);
  expect(tab("#join-body").textContent).toContain("前からのPL さんとして、Googleと連携します");
  await tab.pick("veteran");
  await tab.buttonDrawn(2);
  expect(tab("#join-body").textContent).toContain("もう一度、同じGoogleアカウント");
  await tab.pick("veteran");
  await entered(tab, roomB);
  expect(await players()).toBe(before);
  expect(await DB.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?").bind(roomB, data.identity.player.id).first("role")).toBe("player");
}), 30000);

it("連携が済んでいる人が違うGoogleアカウントを選んでも、別の人として登録も参加もされない", () => withSite(async ({ browser, api, login, createRoom, entered, roomInvite, personal, kp, roomA, tokenOf, wait, DB, requests }) => {
  const old = await personal(kp.token, roomA);
  const { data } = await api("/api/invites/consume", null, "POST", { token: tokenOf(old) });
  const other = await login("other", tokenOf(await roomInvite(kp.token, roomA, "ほかの人")));
  const roomB = await createRoom(kp.token, "部屋B");
  const invite = await roomInvite(kp.token, roomB);
  const count = sql => DB.prepare("SELECT count(*) n FROM " + sql).first("n");
  const before = await count("players"), start = requests.length;
  const unused = async () => {
    expect(await count("players")).toBe(before);
    expect(await count("room_invites WHERE claimed_at IS NULL")).toBe(1);
    expect(await count(`room_players WHERE room_id='${roomB}'`)).toBe(1);
  };
  const wrongOnes = async (tab, text) => {
    for (const sub of ["stranger", "other"]) { // 未登録のアカウントと、別の人のアカウント
      const drawn = tab.drawn;
      await tab.pick(sub);
      await tab.buttonDrawn(drawn + 1);
      expect(tab("#join-message").textContent).toContain(text);
      await unused();
    }
  };
  // いま連携したばかりの人。
  const tab = browser().tab("/images/rooms.html" + invite);
  tab.all("#join-body .rm-choice")[1].click();
  tab.type("#join-token", tokenOf(old));
  tab.submit("#join-body form");
  await tab.buttonDrawn(1);
  await tab.pick("veteran");
  await tab.buttonDrawn(2);
  await wrongOnes(tab, "前からのPL さんと連携したGoogleアカウントではありません");
  expect(tab.api).toBeUndefined(); // 違う人のログインは残さない
  // 前に連携が済んでいて、本人用のリンクで入っている人。
  const back = browser().tab("/images/rooms.html" + invite, { token: data.sessionToken });
  await back.buttonDrawn(1);
  expect(back("#join-body").textContent).toContain("連携が済んでいます");
  await wrongOnes(back, "前からのPL さんと連携したGoogleアカウントではありません");
  expect(back.api).toBe(data.sessionToken);
  expect(requests.slice(start).some(r => r.url.endsWith("/login") && JSON.parse(r.body).invite)).toBe(false);
  await back.pick("veteran");
  await entered(back, roomB);
  expect(await DB.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?").bind(roomB, data.identity.player.id).first("role")).toBe("player");
  expect(await count("players")).toBe(before);
  expect(other.playerId).not.toBe(data.identity.player.id);
}), 30000);

it("観戦者と初代KPには、部屋の招待を開いたときに別の案内を出す", () => withSite(async ({ browser, api, login, createRoom, entered, roomInvite, personal, kp, roomA, tokenOf, wait, DB }) => {
  const watcher = tokenOf(await personal(kp.token, roomA, "観戦の人"));
  const { data } = await api("/api/invites/consume", null, "POST", { token: watcher });
  await DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(data.identity.player.id).run();
  const roomB = await createRoom(kp.token, "部屋B");
  const invite = await roomInvite(kp.token, roomB);
  const open = async token => {
    const tab = browser().tab("/images/rooms.html" + invite);
    tab.all("#join-body .rm-choice")[1].click();
    tab.type("#join-token", token);
    tab.submit("#join-body form");
    await tab.buttonDrawn(1);
    return tab;
  };
  expect((await open(watcher))("#join-body").textContent).toContain("観戦の人 さんは観戦者です");
  // KPの再入室用リンクは使わずに残し、決まっているアカウントへ案内する。ほかのアカウントは登録しない。
  const tab = await open("kp1." + "a".repeat(43));
  expect(tab("#join-body").textContent).toContain("KPに決めてあるGoogleアカウント");
  const before = await DB.prepare("SELECT count(*) n FROM players").first("n");
  await tab.pick("stranger");
  await tab.buttonDrawn(2);
  expect(tab("#join-message").textContent).toContain("登録されていません");
  expect(await DB.prepare("SELECT count(*) n FROM players").first("n")).toBe(before);
  // KPは誰として入るかを確かめてから進む。自分の部屋なのでKPのまま入り、招待は使われない。
  await tab.pick("owner");
  await wait(() => expect(tab("#join-body").textContent).toContain("主催 さんとして参加します"));
  expect(tab("#join-body").textContent).toContain("今の役割のまま入り、招待は使われません");
  tab.press("この部屋に参加する");
  await entered(tab, roomB);
  expect(tab("#room-delete").hidden).toBe(false);
  // 観戦者がGoogleで入っているときも、観戦者のまま入り、招待は残る。
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  await DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(guest.playerId).run();
  const again = browser().tab("/images/rooms.html" + await roomInvite(kp.token, roomA), guest);
  await wait(() => expect(again("#join-body").textContent).toContain("ゲスト さんとして参加します"));
  again.press("この部屋に参加する");
  await entered(again, roomA);
  expect(again("#who").textContent).toContain("（観戦中）");
  expect(await DB.prepare("SELECT count(*) n FROM room_invites WHERE claimed_at IS NULL").first("n")).toBe(2);
}), 30000);

it("キャラと画像は、今いる部屋で観戦中なら見るだけ、KPなら変えられる", () => withSite(async ({ browser, api, login, roomInvite, createRoom, kp, roomA, tokenOf, wait, DB, requests }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  await DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(guest.playerId).run();
  const see = async (path, canEdit) => {
    const tab = browser().tab(path, guest);
    await wait(() => expect(tab("#app").hidden).toBe(false));
    const images = path.includes("images.html");
    await wait(() => expect(tab(images ? ".ip-drop" : ".ce-head-actions")).toBeTruthy());
    const text = tab(images ? ".ip-drop" : ".ce-head-actions").textContent;
    expect(text.includes("観戦中のため閲覧のみ"), path).toBe(!canEdit);
    expect(tab("#who").textContent.includes("（観戦中）"), path).toBe(!canEdit);
    return tab;
  };
  const pages = ["/images/characters.html", "/images/images.html"];
  // 観戦者としてだけ部屋にいる人は、部屋を付けずに開いても変えられない。
  for (const page of pages) { await see(page, false); await see(`${page}?room=${roomA}`, false); }
  const second = (await api("/api/rooms/join", guest.token, "POST", { token: tokenOf(await roomInvite(kp.token, await createRoom(kp.token, "部屋C"))) })).data.id;
  await DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(guest.playerId).run();
  for (const page of pages) await see(page, false); // 部屋が2つあって決まらないとき
  // 自分の部屋を作ると、そこではKPなので変えられる。観戦中の部屋では変えられないまま。
  const own = await createRoom(guest.token, "自分の部屋");
  for (const page of pages) {
    await see(`${page}?room=${roomA}`, false);
    await see(`${page}?room=${second}`, false);
    await see(`${page}?room=${own}`, true);
  }
  const tab = await see(`/images/characters.html?room=${own}`, true);
  const start = requests.length;
  tab(".cl-new").click();
  tab.press("一般探索者を作成");
  tab.type(".cl-create-form input", "テスト");
  tab.submit(".cl-create-form");
  // 書き込みには今いる部屋が付き、サーバーもその部屋の役割で決める。
  await wait(() => expect(tab.w.location.hash).toMatch(/^#\/c\//));
  expect(requests.slice(start).some(r => r.url.endsWith(`/api/characters?roomId=${own}`))).toBe(true);
  expect((await api(`/api/characters?roomId=${roomA}`, guest.token, "POST", { name: "テスト" })).error.code).toBe("FORBIDDEN");
}), 60000);

it("入室画面に貼り付けた部屋の招待は、その画面の接続先と違うサーバーへは送らない", () => withSite(async ({ browser, roomInvite, kp, roomA, tokenOf, wait, requests }) => {
  const code = tokenOf(await roomInvite(kp.token, roomA));
  for (const page of ["board", "characters", "images", "rooms"]) {
    const tab = browser().tab(`/images/${page}.html`);
    await tab.buttonDrawn(1);
    const start = requests.length;
    tab.type("#api", "https://other.example.test");
    tab.type("#token", code);
    tab.submit("#login");
    await wait(() => { expect(tab.path).toBe("rooms.html"); expect(tab("#message").textContent).toContain("接続先が違うようです"); });
    expect(tab("#join").hidden).toBe(true);
    expect(requests.slice(start).every(r => !String(r.body).includes("rm1.") && !r.url.includes("other.example.test")), page).toBe(true);
    // 接続先が同じなら、そのまま受け取る。
    const same = browser().tab(`/images/${page}.html`);
    await same.buttonDrawn(1);
    same.type("#token", code);
    same.submit("#login");
    await wait(() => { expect(same.path).toBe("rooms.html"); expect(same("#join").hidden).toBe(false); });
  }
}), 30000);

it("本人用のリンクで入っている間は部屋を作れず、抜ける前に再発行できないことを知らせる", () => withSite(async ({ browser, api, entered, personal, kp, roomA, tokenOf, wait, listed }) => {
  const { data } = await api("/api/invites/consume", null, "POST", { token: tokenOf(await personal(kp.token, roomA)) });
  const tab = browser().tab("/images/board.html", { token: data.sessionToken });
  await entered(tab, roomA); // 部屋が1つなら、URLになくてもそのまま入る
  tab("#room-leave").click();
  expect(tab(".ce-confirm").textContent).toContain("KPにも再発行できず");
  tab.press("部屋を抜ける", ".ce-confirm");
  await listed(tab, ["部屋A"]);
  expect(tab("#create").hidden).toBe(true);
  expect(tab("#create-google").textContent).toContain("Googleでのログインが必要です");
  tab.press("部屋Aに入る");
  await entered(tab, roomA);
}), 30000);

it("無効な部屋招待ではログインを保って一覧を出し、接続先の違う招待では何も送らない", () => withSite(async ({ browser, api, listed, entered, roomInvite, kp, roomA, wait, requests, login, tokenOf, createRoom }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const roomB = await createRoom(kp.token, "部屋B");
  const hash = await roomInvite(kp.token, roomB);
  const list = (await api(`/api/rooms/${roomB}/room-invites`, kp.token)).data;
  // 別の画面で開いても、部屋の招待は部屋一覧が受ける。ログインは残る。
  const tab = browser().tab("/images/board.html" + hash, guest);
  await wait(() => { expect(tab.path).toBe("rooms.html"); expect(tab("#join-body").textContent).toContain("ゲスト さんとして参加します"); });
  await api(`/api/rooms/${roomB}/room-invites/${list[0].id}/revoke`, kp.token, "POST", { expectedVersion: 1 });
  tab.press("この部屋に参加する");
  await listed(tab, ["部屋A"]);
  expect(tab("#rooms-error").textContent).toContain("この招待では参加できませんでした");
  expect(tab.api).toBe(guest.token);

  // すでに参加している部屋の招待は、役割を変えず、招待も使わない。
  const spare = await roomInvite(kp.token, roomA);
  tab.go("/images/rooms.html" + spare);
  await wait(() => expect(tab("#join-body").textContent).toContain("ゲスト さんとして参加します"));
  tab.press("この部屋に参加する");
  await entered(tab, roomA);
  expect((await api(`/api/rooms/${roomA}/room-invites`, kp.token)).data.filter(i => i.status === "active")).toHaveLength(1);

  const count = requests.length;
  const wrong = browser().tab("/images/rooms.html#invite=rm1.abc&api=https%3A%2F%2Fother.example.test");
  expect(wrong("#message").textContent).toContain("接続先が違うようです");
  expect(wrong("#join").hidden).toBe(true);
  await wrong.buttonDrawn(1);
  expect(requests.slice(count).every(r => !String(r.body).includes("rm1.") && !r.url.includes("other.example.test"))).toBe(true);
}), 30000);

it("盤面の「PLを招待」は、部屋の招待と本人用リンクを分けて扱い、発行したときだけリンクを出す", () => withSite(async ({ browser, api, entered, kp, roomA, wait, tokenOf, login, requests }) => {
  const host = browser().tab("/images/board.html?room=" + roomA, kp);
  await entered(host, roomA);
  host("#invite-open").click();
  const ready = () => wait(() => expect(host("#invite-manager button[type=submit]").disabled).toBe(false));
  const issue = async name => { await ready(); host("#invite-name").value = name; host("#invite-manager button[type=submit]").click(); await wait(() => expect(host(".bd-invite-result input")).toBeTruthy()); await ready(); return host(".bd-invite-result input").value; };
  const first = tokenOf(new URL(await issue("友人")).hash);
  expect(first).toMatch(/^rm1\./);
  expect(host(".bd-invite-list").textContent).toContain("未使用");
  host.press("再発行", ".bd-invite-list"); host.press("再発行", ".ce-confirm");
  await wait(() => expect(host("#invite-manager [role=status]").textContent).toContain("再発行しました"));
  await ready();
  const second = tokenOf(new URL(host(".bd-invite-result input").value).hash);
  expect(second).not.toBe(first);
  // 開いている間に使われたら、変えられないことを知らせて一覧を取り直す。
  await login("friend", second);
  host.press("無効化", ".bd-invite-list"); host.press("無効化", ".ce-confirm");
  await wait(() => expect(host("#invite-manager [role=status]").textContent).toContain("もう参加に使われました"));
  await ready();
  expect(host(".bd-invite-list").textContent).toContain("参加済み（友人）");
  expect(host.all(".bd-invite-list button")).toHaveLength(0);

  host.press("Googleを使わない人");
  const own = tokenOf(new URL(await issue("紙の人")).hash);
  expect(own).not.toMatch(/^rm1\./);
  expect(JSON.parse(requests.filter(r => r.url.endsWith(`/api/rooms/${roomA}/invites`) && r.body).at(-1).body)).not.toHaveProperty("playerId");
  host.press("無効化", ".bd-invite-list"); host.press("無効化", ".ce-confirm");
  await wait(() => expect(host(".bd-invite-list").textContent).toContain("無効 ・"));
  expect(JSON.parse(requests.filter(r => r.url.endsWith("/revoke")).at(-1).body)).toEqual({ roomId: roomA, expectedVersion: 1 });
}), 30000);

it("TOPは、ログインしていれば部屋一覧へのボタンになり、期限切れならLoginに戻る", () => withSite(async ({ browser, kp, wait, DB, listed }) => {
  const tab = browser().tab("/index.html", kp);
  expect(tab("#top-login").textContent).toBe("部屋一覧");
  await DB.prepare("UPDATE rooms SET is_archived=1").run(); // 部屋がなくてもログインは有効
  tab("#top-login").click();
  await listed(tab, []);
  expect(tab("#create").hidden).toBe(false);
  const expired = browser().tab("/index.html", { token: "v1.bad.bad" });
  await wait(() => expect(expired("#top-login").textContent).toBe("Login"));
  expect(expired.api).toBeUndefined();
}), 30000);

it("抜けた人の秘匿キャラは、KPだけが中身を見ないまま盤面から外せる。戻ってきたあとは外せない", () => withSite(async ({ browser, api, login, entered, roomInvite, kp, roomA, tokenOf, wait, hubOf, DB }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const { data: character } = await api("/api/characters", guest.token, "POST", { name: "ひみつの名前" });
  const { data: saved } = await api("/api/characters/" + character.id, guest.token, "PATCH", { revision: character.revision, patch: { visibility: "creator" } });
  const peer = { deserializeAttachment: () => ({ v: 2, roomId: roomA, playerId: guest.playerId, role: "player", inviteId: null }), send() {}, close() {} };
  const bring = async () => {
    const id = crypto.randomUUID(), { hub } = hubOf(roomA), room = await hub.getRoom(roomA);
    await hub.webSocketMessage(peer, JSON.stringify({ type: "room:command", commandId: crypto.randomUUID(), expectedRevision: room.revision, event: {
      kind: "board-character:upsert", character: { id, roomId: roomA, libraryCharacterId: saved.id, revision: saved.revision, displayNameOverride: null, secretPresentation: "anonymous" } } }));
  };
  await bring();
  const count = () => DB.prepare("SELECT count(*) n FROM board_characters WHERE room_id=? AND is_removed=0").bind(roomA).first("n");
  expect(await count()).toBe(1);
  const host = browser().tab("/images/board.html?room=" + roomA, kp);
  await entered(host, roomA);
  const open = () => { if (!host("#values").open) host(".bd-st-icon")?.click(); };
  const removeButton = () => host.all("button").find(b => b.textContent === "盤面から外す" && !b.closest("[hidden]"));
  await wait(() => expect(host("#app").textContent).toContain("？？？"));
  open();
  expect(removeButton()).toBeUndefined(); // 本人がいる間は外せない
  const leaveAndReload = async () => {
    await api(`/api/rooms/${roomA}/leave`, guest.token, "POST");
    host.go("/images/board.html?room=" + roomA);
    await entered(host, roomA);
    await wait(() => { open(); expect(removeButton()).toBeTruthy(); });
    removeButton().click();
  };
  await leaveAndReload();
  // 確認を出している間に本人が戻ってきたら、外さずに盤面を取り直す。
  await api(`/api/rooms/${roomA}/enter`, guest.token, "POST");
  host("#remove-ok").click();
  await wait(() => { expect(host.sockets).toHaveLength(2); open(); expect(removeButton()).toBeUndefined(); });
  expect(await count()).toBe(1);
  await leaveAndReload();
  expect(host("#remove").open).toBe(true);
  expect(host("#remove").textContent).toContain("作成者は、この部屋を抜けています");
  expect(host("body").innerHTML).not.toContain("ひみつの名前");
  host("#remove-ok").click();
  await vi.waitFor(async () => expect(await count()).toBe(0), { timeout: 5000 });
}), 30000);

it("保存できていないノートがあるときは、部屋を抜ける前に確かめる", () => withSite(async ({ browser, login, entered, roomInvite, kp, roomA, tokenOf, wait, DB }) => {
  const guest = await login("guest", tokenOf(await roomInvite(kp.token, roomA)));
  const tab = browser().tab("/images/board.html?room=" + roomA, guest);
  await entered(tab, roomA);
  await wait(() => expect(tab("#memo-text").disabled).toBe(false));
  tab.type("#memo-text", "抜ける前のメモ");
  tab("#room-leave").click();
  tab.press("部屋を抜ける", ".ce-confirm");
  await wait(() => expect(tab.path).toBe("rooms.html"));
  expect(await DB.prepare("SELECT memo FROM room_private_notes WHERE room_id=? AND player_id=?").bind(roomA, guest.playerId).first("memo")).toBe("抜ける前のメモ");
}), 30000);
