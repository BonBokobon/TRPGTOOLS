import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import { Miniflare } from "miniflare";
import { expect, it, vi } from "vitest";
import { RoomHub } from "../src/worker/room-hub";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

// Exercise normal board startup against one RoomHub and Miniflare D1.
// Replace the socket transport and native dialogs only.
async function withRoom(run) {
  const mf = new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"tabs-ui"}});
  const pages = [], peers = new Set(), errors = [];
  const pending = new Set();
  function track(task) {
    pending.add(task);
    const done = () => pending.delete(task);
    task.then(done, done);
    return task;
  }
  try {
    const DB = await mf.getD1Database("DB");
    await applyMigrations(DB);
    const base = "https://app.example.test";
    const env = { DB, APP_ORIGIN:base, SESSION_SECRET:"tabs-ui-session", BOOTSTRAP_SECRET:"tabs-ui-bootstrap" };
    const fetch = (url,init)=>track(worker.fetch(new Request(new URL(url,base),init),env,{}));
    const boot = await fetch("/api/bootstrap",{method:"POST",headers:{"x-bootstrap-secret":env.BOOTSTRAP_SECRET,"content-type":"application/json"},
      body:JSON.stringify({roomName:"卓",displayName:"KP"})});
    const {data:{sessionToken,identity:{roomId,player:{id:playerId}}}} = await boot.json();
    const headers = {authorization:"Bearer "+sessionToken,"content-type":"application/json"};
    const hub = new RoomHub({getWebSockets:()=>[...peers],storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}}},env);
    env.ROOM_HUB = {idFromName:x=>x,get:()=>({fetch:(url,init)=>hub.fetch(new Request(url,init))})};
    async function invitePlayer(){
      const response=await fetch("/api/rooms/"+roomId+"/invites",{method:"POST",headers,
        body:JSON.stringify({displayName:"PL",role:"player"})});
      const {data:{url,invite}}=await response.json();
      const consumed=await fetch("/api/invites/consume",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({token:new URLSearchParams(new URL(url).hash.slice(1)).get("invite")})});
      const {data}=await consumed.json();
      return {sessionToken:data.sessionToken,playerId:invite.playerId,role:"player",inviteId:invite.id};
    }
    function page(actor={sessionToken,playerId,role:"kp",inviteId:null}){
      const sent=[];
      class LocalSocket {
        static OPEN=1;
        readyState=1;
        constructor(){
          this.peer = {
            deserializeAttachment:()=>({v:2,roomId,playerId:actor.playerId,role:actor.role,inviteId:actor.inviteId}),
            send:data=>{ if(this.readyState===1) this.onmessage?.({data}); },
            close:code=>this.close(code),
          };
          peers.add(this.peer);
          track(this.snapshot().catch(e=>errors.push(e)));
        }
        async snapshot(){
          const room = await hub.getRoom(roomId);
          const state = await hub.snapshot(room,actor.playerId,actor.role);
          this.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state}));
        }
        send(data){
          sent.push(JSON.parse(data));
          track(hub.webSocketMessage(this.peer,data).catch(e=>errors.push(e)));
        }
        close(code=1000){
          this.readyState=3;
          peers.delete(this.peer);
          this.onclose?.({code});
        }
      }
      const path = "src/ui/board/board";
      const dom = new JSDOM(readFileSync(path+".html","utf8"),{url:base+"/board.html?room="+roomId,
        runScripts:"outside-only",pretendToBeVisual:true});
      const w = dom.window;
      pages.push(w);
      Object.assign(w,{fetch,AbortController,WebSocket:LocalSocket,structuredClone,scrollTo:()=>{},TextEncoder,TextDecoder});
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.sessionStorage.setItem("trpgtools.images.session",JSON.stringify({api:base,session:actor.sessionToken}));
      const bundle = buildSync({entryPoints:[path+".ts"],bundle:true,write:false,outdir:"dist",format:"iife",
        loader:{".css":"empty",".webp":"dataurl",".mp3":"dataurl",".svg":"dataurl",".png":"dataurl"}});
      w.eval(bundle.outputFiles[0].text);
      return Object.assign(selector=>w.document.querySelector(selector),{sent});
    }
    const wait = fn=>vi.waitFor(()=>{if(errors.length) throw errors[0]; fn();},{timeout:5000,interval:25});
    function edit(input,value){
      input.value=String(value);
      input.dispatchEvent(new input.ownerDocument.defaultView.Event("input",{bubbles:true}));
    }
    await run({page,wait,edit,invitePlayer,DB});
  } finally {
    // Leave before destroying the DOM, even if a resync ticket is still pending.
    try {
      for (const w of pages) {
        w.confirm = () => true;
        w.document.getElementById("logout").click();
      }
      while (pending.size) await Promise.allSettled([...pending]);
    } finally {
      for (const w of pages) w.close();
      await mf.dispose();
    }
  }
  expect(errors).toEqual([]);
}

it("途中参加・離脱・再参加で未読と送り先を切り替え、誤送信を止めて削除を確認する (#96)",()=>withRoom(async({page,invitePlayer,wait,edit,DB})=>{
  const player=await invitePlayer();
  const kp=page(), pl=page(player);
  const tab='#chat-tabs [data-tab-id]:not([data-tab-id="main"])';
  const unread=tab+" .bd-chat-tab-unread";
  const checkbox="#chat-tab-people input";
  const toggle=async()=>{
    await wait(()=>expect(pl("#chat-tab-create").open).toBe(false));
    pl("#chat-tab-edit").click();
    const adding=!pl(checkbox).checked;
    pl(checkbox).click();
    pl("#chat-tab-ok").click();
    await wait(()=>{
      expect(pl("#chat-tab-create").open).toBe(false);
      expect(pl("#chat-tab-viewers").textContent.includes("KP")).toBe(adding);
    });
  };
  const post=async text=>{
    edit(pl("#text"),text);
    pl("#send").click();
    await wait(()=>expect(pl("#log").textContent).toContain(text));
  };
  await wait(()=>{
    expect(kp(".bd-chat-tab-add")).toBeTruthy();
    expect(pl(".bd-chat-tab-add")).toBeTruthy();
  });
  pl(".bd-chat-tab-add").click();
  expect(pl(checkbox).checked).toBe(true);
  pl(checkbox).click();
  edit(pl("#chat-tab-name"),"相談");
  pl("#chat-tab-ok").click();
  await wait(()=>expect(pl(tab)?.getAttribute("aria-selected")).toBe("true"));
  await post("参加前");
  expect(kp(tab)).toBeNull();
  await toggle();
  await wait(()=>expect(kp(tab)).toBeTruthy());
  expect(kp(unread)).toBeNull();
  kp(tab).click();
  expect(kp("#composer-target").textContent).toBe("送り先: 相談");
  expect(kp("#chat-tab-viewers").textContent).toContain("PL");
  expect(kp("#log").textContent).toContain("参加前");
  expect(kp("#chat-tab-edit").hidden).toBe(true);

  edit(kp("#text"),"送ってはいけない下書き");
  await toggle();
  await wait(()=>expect(kp(tab)).toBeNull());
  expect(kp("#log").textContent).not.toContain("参加前");
  // 書きかけが残っているので、送り先は「未選択」。選び直すまで何も送らない（夏目 2027-01-01）。
  expect(kp("#composer-target").textContent).toContain("未選択");
  expect(kp("#chat-tabs [aria-selected=true]")).toBeNull();
  expect(kp("#notice").textContent).toContain("タブ「相談」が見られなくなりました");
  const count=kp.sent.length;
  expect(kp("#send").disabled).toBe(true);
  kp("#composer").dispatchEvent(new (kp("#composer").ownerDocument.defaultView.Event)("submit",{cancelable:true}));
  expect(kp("#notice").textContent).toBe("送り先が未選択です。チャットのタブを選んでください。");
  expect(kp("#text").value).toBe("送ってはいけない下書き");
  expect(kp.sent).toHaveLength(count);
  kp("[data-tab-id=main]").click();
  expect(kp("#composer-target").textContent).toBe("送り先: メイン");
  expect(kp("#send").disabled).toBe(false);
  expect(kp.sent).toHaveLength(count);
  edit(kp("#text"),"");
  await post("不在中");
  expect(kp("#log").textContent).not.toContain("不在中");
  await toggle();
  await wait(()=>expect(kp(unread)?.textContent).toBe("1"));
  kp(tab).click();
  expect(kp(unread)).toBeNull();
  expect(kp("#log").textContent).toContain("不在中");
  expect(await DB.prepare("SELECT count(*) AS n FROM logs WHERE content=?").bind("送ってはいけない下書き").first("n")).toBe(0);

  pl("#chat-tab-edit").click();
  pl("#chat-tab-delete").click();
  expect(pl("#chat-tab-delete-note").hidden).toBe(false);
  expect(pl("#chat-tab-delete-note").textContent).toBe("全ての履歴が削除されます。");
  expect(pl(tab)).toBeTruthy();
  pl("#chat-tab-delete").click();
  await wait(()=>{
    expect(pl(tab)).toBeNull();
    expect(kp(tab)).toBeNull();
    expect(kp("#log").textContent).not.toContain("不在中");
  });
}),20000);

it("ダイスの音をほかのタブで切り替えたら、こちらのボタンの表示もそろう",()=>withRoom(async({page,wait})=>{
  const kp=page();
  const sound=()=>kp("#dice-sound");
  await wait(()=>expect(sound().getAttribute("aria-pressed")).toBe("true"));
  const w=sound().ownerDocument.defaultView, key="trpgtools.board.diceSound";
  w.localStorage.setItem(key,"off");
  w.dispatchEvent(new w.StorageEvent("storage",{key:"other"}));
  expect(sound().getAttribute("aria-pressed")).toBe("true");
  w.dispatchEvent(new w.StorageEvent("storage",{key}));
  expect(sound().getAttribute("aria-pressed")).toBe("false");
  sound().click();
  expect(w.localStorage.getItem(key)).toBe("on");
  expect(sound().getAttribute("aria-pressed")).toBe("true");
}),20000);
