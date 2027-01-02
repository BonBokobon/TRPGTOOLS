import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import { Miniflare } from "miniflare";
import { expect, it, vi } from "vitest";
import { RoomHub } from "../src/worker/room-hub";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

// Run both page entry points. Only the WebSocket transport and native dialog
// methods are replaced. Commands, snapshots, HTTP reads/writes and D1 are real.
/** アプリの確認のボタンを、書いてある名前で押す。 */
function answer(board, label) {
  const button=[...board(".ce-confirm").querySelectorAll("button")].find(b=>b.textContent===label);
  expect(button,label).toBeTruthy();
  button.click();
}
async function withRoom(run, extraData={}) {
  const mf = new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"sync-ui"}});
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
    const env = { DB, APP_ORIGIN:base, SESSION_SECRET:"sync-ui-session", BOOTSTRAP_SECRET:"sync-ui-bootstrap" };
    const fetch = (url,init)=>track(worker.fetch(new Request(new URL(url,base),init),env,{}));
    const boot = await fetch("/api/bootstrap",{method:"POST",headers:{"x-bootstrap-secret":env.BOOTSTRAP_SECRET,"content-type":"application/json"},
      body:JSON.stringify({roomName:"卓",displayName:"KP"})});
    const {data:{sessionToken,identity:{roomId,player:{id:playerId}}}} = await boot.json();
    const headers = {authorization:"Bearer "+sessionToken,"content-type":"application/json"};
    const created = await fetch("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"探索者"})});
    const {data:{id,revision:initial}} = await created.json();
    const seeded = await fetch("/api/characters/"+id,{method:"PATCH",headers,
      body:JSON.stringify({revision:initial,patch:{data:{...extraData,derived:{san:{current:60}}}}})});
    expect(seeded.status).toBe(200);
    const {data:{revision}} = await seeded.json();
    const hub = new RoomHub({getWebSockets:()=>[...peers],storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}}},env);
    env.ROOM_HUB = {idFromName:x=>x,get:()=>({fetch:(url,init)=>hub.fetch(new Request(url,init))})};
    const peer = {deserializeAttachment:()=>({v:2,roomId,playerId,role:"kp",inviteId:null}),send(){}};
    const boardId = crypto.randomUUID();
    await hub.webSocketMessage(peer,JSON.stringify({type:"room:command",commandId:"bring",expectedRevision:0,event:{
      kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:id,revision,displayNameOverride:null,secretPresentation:"name-and-portrait"}
    }}));
    async function invitePlayer(){
      const response=await fetch("/api/rooms/"+roomId+"/invites",{method:"POST",headers,
        body:JSON.stringify({displayName:"PL",role:"player"})});
      const {data:{url,invite}}=await response.json();
      const consumed=await fetch("/api/invites/consume",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({token:new URLSearchParams(new URL(url).hash.slice(1)).get("invite")})});
      const {data}=await consumed.json();
      return {sessionToken:data.sessionToken,playerId:invite.playerId,role:"player",inviteId:invite.id};
    }
    function page(name,actor={sessionToken,playerId,role:"kp",inviteId:null},chatTabs=false,prepareWindow){
      const transport = {};
      class LocalSocket {
        static OPEN=1;
        readyState=1;
        constructor(){
          transport.socket=this;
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
          if (transport.intercept?.(JSON.parse(data))) return;
          track(hub.webSocketMessage(this.peer,data).catch(e=>errors.push(e)));
        }
        close(code=1000){
          this.readyState=3;
          peers.delete(this.peer);
          this.onclose?.({code});
        }
      }
      const path = "src/ui/"+name+"/"+name;
      const dom = new JSDOM(readFileSync(path+".html","utf8"),{url:base+"/"+name+".html"+(name==="characters"?"#/c/"+id:""),
        runScripts:"outside-only",pretendToBeVisual:true});
      const w = dom.window;
      pages.push(w);
      Object.assign(w,{fetch,AbortController,WebSocket:LocalSocket,structuredClone,scrollTo:()=>{},TextEncoder,TextDecoder});
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.sessionStorage.setItem("trpgtools.images.session",JSON.stringify({api:base,session:actor.sessionToken}));
      const entry=chatTabs ? {stdin:{contents:'import { boot } from "./src/ui/board/board"; boot({chatTabs:true});',resolveDir:process.cwd()}} : {entryPoints:[path+".ts"]};
      if (chatTabs) w.__BOARD_NO_BOOT__=true;
      const bundle = buildSync({...entry,bundle:true,write:false,outdir:"dist",format:"iife",
        loader:{".css":"empty",".webp":"dataurl",".mp3":"dataurl",".svg":"dataurl",".png":"dataurl"}});
      prepareWindow?.(w);
      w.eval(bundle.outputFiles[0].text);
      return Object.assign(selector=>w.document.querySelector(selector),{transport});
    }
    const wait = fn=>vi.waitFor(()=>{if(errors.length) throw errors[0]; fn();},{timeout:5000,interval:25});
    function edit(input,value){
      input.value=String(value);
      input.dispatchEvent(new input.ownerDocument.defaultView.Event("input",{bubbles:true}));
    }
    const san='input[aria-label="SANの現在値"]';
    const stored=async()=>{
      const row=await DB.prepare("SELECT b.snapshot_json,c.data_json FROM board_characters b JOIN library_characters c ON c.id=b.library_character_id WHERE b.id=?").bind(boardId).first();
      return [row.snapshot_json,row.data_json].map(json=>JSON.parse(json).derived.san.current);
    };
    const send=async(commandId,event)=>hub.webSocketMessage(peer,JSON.stringify({type:"room:command",commandId,expectedRevision:0,event}));
    const patch=async patch=>fetch("/api/characters/"+id,{method:"PATCH",headers,body:JSON.stringify({revision,patch})});
    await run({DB,id,revision,page,wait,edit,stored,invitePlayer,send,patch,boardId,san,hub,roomId,playerId,peers,fetch,headers,
      revoke:inviteId=>fetch("/api/invites/"+inviteId+"/revoke",{method:"POST",headers}),
      remove:()=>fetch("/api/characters/"+id,{method:"DELETE",headers})});
  } finally {
    // Leave before destroying the DOM, even if a resync ticket is still pending.
    try {
      for (const w of pages) {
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

it("盤面とキャラ庫でSANを往復し、未保存の入力・未反映バッジ・D1の値を確認する", ()=>withRoom(async({page,wait,edit,stored,san,hub,roomId,playerId,peers,boardId})=>{
    const board=page("board"), library=page("characters");
    await wait(()=>{expect(board(".bd-st-icon")).toBeTruthy();expect(library(".sync-open")).toBeTruthy();});
    const token=board("button.bd-token");
    token.dispatchEvent(new token.ownerDocument.defaultView.KeyboardEvent("keydown",{key:"ArrowRight"}));
    await wait(()=>expect(board("button.bd-token")).not.toBe(token));
    expect(board(".bd-token").style.left).toBe("70px");
    board(".bd-st-icon").click();
    expect(await stored()).toEqual([60,60]);
    const name=library(".ce-basic-top .ce-grid input");
    edit(name,"");
    expect(library(".sync-open").disabled).toBe(true);
    expect(library(".sync-entry").textContent).toContain("誤り");
    edit(name,"探索者");
    expect(library(".sync-open").disabled).toBe(false);
    edit(board('[data-focus-key="san:current"]'),47);
    expect(board(".sync-open").disabled).toBe(true);
    board(".sync-open").disabled=false;
    board(".sync-open").click();
    expect(board(".sync-dialog")).toBeNull();
    board("#values-ok").click();
    await wait(()=>expect(library(".sync-badge")).toBeTruthy());
    // 変更バッジはキャラクター管理画面の編集画面だけ。盤面のアイコンには付けない（夏目さんの指定 2026-12-23）。
    expect(board(".bd-st-icon .sync-badge")).toBeNull();
    expect(board(".bd-st-icon").title).not.toContain("未反映");
    expect(await stored()).toEqual([47,60]);
    board(".bd-st-icon").click();
    // 盤面側も未反映を受けたことは、盤面でキャラを開いた画面のバッジで待つ。
    await wait(()=>expect(board("#values-menu .sync-badge")).toBeTruthy());
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-actions button")?.disabled).toBe(false));
    expect(board(".sync-content").textContent).toContain("SAN6047");
    // 変更のない分類はチェックを出さない（見直し5-2）。
    expect(board(".sync-content").querySelectorAll("input:checked")).toHaveLength(1);
    expect(board(".sync-content .sync-unchanged").textContent).toContain("（変更なし）");
    board('.sync-content input[value="currentValues"]').click();
    expect(board(".sync-actions button").disabled).toBe(true);
    board('.sync-content input[value="currentValues"]').click();
    board(".sync-actions button").click();
    await wait(()=>expect(library(san)?.value).toBe("47"));
    expect(await stored()).toEqual([47,47]);
    expect(library(".sync-badge")).toBeNull();
    library("#tab-abilities").click();
    edit(library(san),"abc");
    expect(library(".sync-open").disabled).toBe(true);
    edit(library(san),52);
    expect(library(".sync-open").disabled).toBe(true);
    library(".sync-open").disabled=false;
    library(".sync-open").click();
    expect(library(".sync-dialog")).toBeNull();
    library(".ce-head-actions button").click();
    await wait(()=>{expect(library(".sync-badge")).toBeTruthy();expect(library(".sync-open")?.disabled).toBe(false);});
    expect(await stored()).toEqual([47,52]);
    library(".sync-open").click();
    await wait(()=>expect(library(".sync-actions button")?.disabled).toBe(false));
    expect(library(".sync-content").textContent).toContain("SAN4752");
    library(".sync-actions button").click();
    await wait(()=>{expect(board('.bd-bar[aria-label^="SAN 52"]')).toBeTruthy();expect(library(".sync-open")).toBeTruthy();
      expect(library(".sync-badge")).toBeNull();expect(board(".bd-st-icon .sync-badge")).toBeNull();});
    expect(await stored()).toEqual([52,52]);
    expect((await hub.getRoom(roomId)).placements[boardId]).toEqual({position:{x:70,y:60},zIndex:100,positionRevision:1});
    // A change from the other window invalidates an open preview but not an unsaved edit.
    edit(library(san),49);
    board(".bd-st-icon").click();
    edit(board('[data-focus-key="san:current"]'),45);
    board("#values-ok").click();
    await wait(()=>expect(library(".sync-badge")).toBeTruthy());
    expect(library(san).value).toBe("49");
    board(".bd-st-icon").click();
    await wait(()=>expect(board("#values-menu .sync-badge")).toBeTruthy());
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-actions button")?.disabled).toBe(false));
    const stale = board(".sync-actions button");
    library(".ce-head-actions button").click();
    // 盤面とキャラ庫は別々に知らせを受ける。盤面の反映画面が閉じたこと（キャラ庫の版が変わったのを盤面が受けた）も待つ。
    // 盤面のアイコンには変更バッジを出さない（夏目さんの指定 2026-12-23）。
    await wait(()=>{expect(board(".sync-dialog")).toBeNull();expect(library(".sync-badge")?.textContent).toContain("両側");});
    expect(board(".bd-st-icon .sync-badge")).toBeNull();
    stale.click();
    expect(await stored()).toEqual([45,49]);
    board("#values-close").click();
    board(".bd-st-icon").click();
    const status = board("#values-status");
    status.value = "missing";
    status.dispatchEvent(new status.ownerDocument.defaultView.Event("change"));
    board("#values-ok").click();
    await wait(()=>expect(library(".sync-badge")?.textContent).toContain("傷跡"));
    board(".bd-st-icon").click();
    await wait(()=>expect(board("#values-menu .sync-badge")?.textContent).toContain("傷跡"));
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-content strong")?.textContent).toBe("両側で変更"));
    board('.sync-content input[value="status"]').click();
    board(".sync-directions button:last-child").click();
    await wait(()=>expect(board(".sync-content").textContent).toContain("SAN4549"));
    expect(board('.sync-content input[value="status"]').checked).toBe(false);
    board(".sync-actions button").click();
    await wait(()=>expect(board('.bd-bar[aria-label^="SAN 49"]')).toBeTruthy());
    expect(await stored()).toEqual([49,49]);
    await wait(()=>expect([...library(".sync-badge").querySelectorAll(".sync-tag")].map(tag=>tag.textContent)).toEqual(["状態・傷跡・狂気"]));
    expect(board(".bd-st-icon .sync-badge")).toBeNull();
    // A recipient whose character has become hidden must lose the preview and both controls.
    library(".sync-open").click();
    await wait(()=>expect(library(".sync-content").textContent).toContain("状態"));
    board(".bd-st-icon").click();
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-actions button")?.disabled).toBe(false));
    const room = await hub.getRoom(roomId);
    const state = await hub.snapshot(room,playerId,"kp");
    state.boardCharacters[boardId]={id:boardId,secret:true,displayName:"？？？"};
    for (const recipient of peers) recipient.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state}));
    for (const view of [board,library]) {
      expect(view(".sync-dialog")).toBeNull();
      expect(view(".sync-open")).toBeNull();
      expect(view(".sync-badge")).toBeNull();
    }
  }),30000);

it.each([false,true])("反映直後の切断と再送で、開き直した未保存編集を保護する（競合 %s）", conflict=>withRoom(async({page,wait,edit,patch,stored})=>{
  const board=page("board");
  const current='[data-focus-key="san:current"]';
  await wait(()=>expect(board(".bd-st-icon")).toBeTruthy());
  board(".bd-st-icon").click();
  edit(board(current),43);
  board("#values-ok").click();
  await wait(()=>expect(board('.bd-bar[aria-label^="SAN 43"]')).toBeTruthy());
  board(".bd-st-icon").click();
  board(".sync-open").click();
  await wait(()=>expect(board(".sync-actions button")?.disabled).toBe(false));
  const ids=[];
  board.transport.intercept=command=>{
    if(command.event.kind!=="board-character:sync") return false;
    ids.push(command.commandId);
    if(ids.length!==1) return false;
    board.transport.socket.close(1006);
    return true;
  };
  board(".sync-actions button").click();
  expect(board(".sync-dialog")).toBeNull();
  board("#values-close").click();
  board(".bd-st-icon").click();
  edit(board(current),39);
  if(conflict) expect((await patch({data:{derived:{san:{current:51}}}})).ok).toBe(true);
  await wait(()=>expect(board("#notice").textContent).toContain(conflict?"確認できません":"完了しました"));
  expect(ids).toEqual([ids[0],ids[0]]);
  expect(board("#values").open).toBe(true);
  expect(board(current).value).toBe("39");
  expect(await stored()).toEqual([43,conflict?51:43]);
}),15000);

it.each(["creator","delete","revoke"])("別PLでの匿名化と再表示、閲覧権喪失 %s", mode=>withRoom(async({page,wait,invitePlayer,send,patch,remove,revoke,boardId,san,edit})=>{
  const pl=await invitePlayer();
  const library=page("characters",pl);
  await wait(()=>expect(library(".sync-open")).toBeTruthy());
  library(".sync-open").click();
  await wait(()=>expect(library(".sync-content section")).toBeTruthy());
  await send("hide",{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:1,secretPresentation:"anonymous"});
  await wait(()=>expect(library(".sync-dialog")).toBeNull());
  expect(library(".sync-open")).toBeNull();
  expect(library(san).value).toBe("60");
  await send("show",{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:2,secretPresentation:"name-and-portrait"});
  await wait(()=>expect(library(".sync-open")).toBeTruthy());
  if(mode==="creator") edit(library(san),33);
  else library(".sync-open").click();
  const response=await (mode==="creator"?patch({visibility:"creator"}):mode==="delete"?remove():revoke(pl.inviteId));
  expect(response.ok).toBe(true);
  await wait(()=>expect(library(san)).toBeNull());
  expect(library(".sync-dialog")).toBeNull();
  expect(library(".sync-open")).toBeNull();
  expect(library("#view").textContent).not.toContain("探索者");
}),15000);

it.each(["board-character:sync-preview","board-character:sync"])("FORBIDDENが先に届いたら名前と操作を残さない %s", kind=>withRoom(async({page,wait,send,boardId})=>{
  await send("san",{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,
    patch:{currentValues:{san:40}},logValues:false});
  const library=page("characters");
  await wait(()=>expect(library(".sync-open")).toBeTruthy());
  library.transport.intercept=command=>{
    if(command.event.kind!==kind) return false;
    library.transport.socket.peer.send(JSON.stringify({type:"room:error",commandId:command.commandId,code:"FORBIDDEN"}));
    return true;
  };
  library(".sync-open").click();
  const dialog=library(".sync-dialog");
  expect(dialog.textContent).toContain("探索者");
  if(kind==="board-character:sync"){
    await wait(()=>expect(library(".sync-actions button")?.disabled).toBe(false));
    library(".sync-actions button").click();
  }
  await wait(()=>expect(library(".sync-dialog")).toBeNull());
  expect(dialog.textContent).toBe("");
  expect(dialog.querySelector("button")).toBeNull();
  await wait(()=>expect(library(".sync-open")).toBeTruthy());
}),15000);

it("盤面のキャラをDEX順で表示し、並び順を開いたまま秘匿になっても名前・DEXを残さない", () =>
  withRoom(async({page,wait,hub,roomId,playerId,boardId})=>{
    const board = page("board");
    await wait(()=>expect(board(".bd-st-icon")).toBeTruthy());
    const room = await hub.getRoom(roomId);
    const state = await hub.snapshot(room,playerId,"kp");
    const update = () => board.transport.socket.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state}));
    const fast = structuredClone(state.boardCharacters[boardId]);
    fast.id = "second";
    fast.name = "俊足";
    fast.snapshot.abilities.dex = {base:17,increase:0,temporaryChanges:[]};
    state.boardCharacters[fast.id] = fast;
    update();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    expect(board("#order-open").hidden).toBe(false);
    expect(board("#order-reset-icon")).toBeNull();
    board("#order-reset").click();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    const dex = state.boardCharacters[boardId].snapshot.abilities.dex;
    dex.base = 10;
    dex.temporaryChanges = [{id:"boost",label:"加速",amount:10}];
    update();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    board("#order-reset").click();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    dex.temporaryChanges = [];
    update();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    board("#order-reset").click();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    const storage = board("#characters").ownerDocument.defaultView.localStorage;
    const key = "trpgtools.board.order." + JSON.stringify([roomId,playerId]);
    const drag = end => {
      const grip = board("#characters .bd-order-grip");
      grip.setPointerCapture = () => {};
      const pointer = {pointerId:1,isPrimary:true,button:0};
      const rows = Array.from(board("#characters").children);
      rows.forEach((row,i)=>row.getBoundingClientRect=()=>({top:i*50,height:42}));
      grip.onpointerdown(pointer);
      grip.onpointermove({...pointer,clientY:90});
      grip["on"+end]({...pointer,type:end});
    };
    drag("pointercancel");
    expect(storage.getItem(key)).toBeNull();
    drag("pointerup");
    expect(JSON.parse(storage.getItem(key))).toEqual([boardId,fast.id]);
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    expect(board("#order-open").hidden).toBe(false);
    state.boardCharacters.third = {...fast,id:"third",name:"追加"};
    update();
    expect(JSON.parse(storage.getItem(key))).toEqual([boardId,fast.id,"third"]);
    expect(board("#characters li:last-child .bd-name").textContent).toBe("追加");
    delete state.boardCharacters.third;
    update();
    expect(JSON.parse(storage.getItem(key))).toEqual([boardId,fast.id]);
    board("#order-reset").click();
    expect(storage.getItem(key)).toBeNull();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    board("#order-open").click();
    expect(board("#order-list small").textContent).toBe("DEX 17");
    expect(board("#order-description").textContent).not.toContain("この端末で");
    const speaker = board("#speaker").value;
    const portraits = board("#portraits").innerHTML;
    const down = board("#order-list li:first-child button:last-child");
    down.focus();
    down.click();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    expect(board("#order-list li:last-child button").ownerDocument.activeElement).toBe(board("#order-list li:last-child button"));
    expect(board("#speaker").value).toBe(speaker);
    expect(board("#portraits").innerHTML).toBe(portraits);
    update();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    board("#order-reset").click();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    // Even a malformed full payload for someone else's anonymous card must not reveal its DEX.
    state.boardCharacters[fast.id] = {...fast, creatorPlayerId:"other", secretPresentation:"anonymous"};
    update();
    expect(board("#order-list").outerHTML).not.toMatch(/俊足|DEX 17/);
    expect(board("#order-list").textContent).toContain("？？？");
    state.boardCharacters[fast.id] = {id:fast.id,secret:true,displayName:"？？？"};
    update();
    expect(board("#characters .bd-name").textContent).toBe("？？？");
    update();
    expect(board("#characters .bd-name").textContent).toBe("？？？");
    expect(board("#order-list").outerHTML).not.toMatch(/俊足|DEX 17/);
    expect(board("#order-list").textContent).toContain("？？？");
    board("#order-list li:first-child button:last-child").click();
    expect(storage.getItem(key)).not.toBeNull();
    const cards = state.boardCharacters;
    state.boardCharacters = {};
    update();
    expect(storage.getItem(key)).toBeNull();
    expect(board("#order-open").hidden).toBe(true);
    state.boardCharacters = cards;
    update();
    expect(storage.getItem(key)).toBeNull();
    board("#order-close").click();
    expect(board("#order-list").childElementCount).toBe(0);
    board("#order-open").click();
    board("#logout").click();
    expect(board("#order").open).toBe(false);
    expect(board("#order-list").childElementCount).toBe(0);
  }),30000);

it("限定タブの発言はKPにも配信せず、参加者変更と削除で両画面の履歴を入れ替える",()=>withRoom(async({page,invitePlayer,wait,edit})=>{
  const player=await invitePlayer();
  const kp=page("board",undefined,true), pl=page("board",player,true);
  await wait(()=>{expect(kp(".bd-chat-tab-add")).toBeTruthy();expect(pl(".bd-chat-tab-add")).toBeTruthy();});
  edit(kp("#text"),"みんなの発言");
  kp("#send").click();
  await wait(()=>expect(pl("#log").textContent).toContain("みんなの発言"));
  const kpCheckbox="#chat-tab-people input";
  const tab='#chat-tabs [data-tab-id]:not([data-tab-id="main"])';
  pl(".bd-chat-tab-add").click();
  expect(pl(kpCheckbox).checked).toBe(true);
  pl(kpCheckbox).click();
  edit(pl("#chat-tab-name"),"相談");
  pl("#chat-tab-ok").click();
  await wait(()=>expect(pl(tab)?.getAttribute("aria-selected")).toBe("true"));
  edit(pl("#text"),"内緒の会話");
  pl("#send").click();
  await wait(()=>expect(pl("#log").textContent).toContain("内緒の会話"));
  expect(kp(tab)).toBeNull();
  expect(kp("#log").textContent).not.toContain("内緒の会話");
  const toggle=()=>{
    pl("#chat-tab-edit").click();
    pl(kpCheckbox).click();
    pl("#chat-tab-ok").click();
  };
  toggle();
  await wait(()=>expect(kp(tab)).toBeTruthy());
  kp(tab).click();
  expect(kp("#log").textContent).toContain("内緒の会話");
  expect(kp("#chat-tab-edit").hidden).toBe(true);
  const win=kp("#log").ownerDocument.defaultView;
  const saved=[];
  win.URL.createObjectURL=blob=>{saved.push(blob);return "blob:test";};
  win.HTMLAnchorElement.prototype.click=function(){expect(this.download).toMatch(/^session-log_\d{4}-\d{2}-\d{2}_\d{4}\.txt$/);};
  const read=blob=>new Promise(resolve=>{
    const reader=new win.FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.readAsText(blob);
  });
  kp("#log-save").click();
  expect(kp("#log-tab-warning").hidden).toBe(false);
  kp("#log-download").click();
  const current=await read(saved[0]);
  expect(current).toContain("[相談]");
  expect(current).not.toContain("みんなの発言");
  kp("#log-save").click();
  kp("#log-range").value="all";
  kp("#log-range").dispatchEvent(new win.Event("change"));
  kp("#log-personal").click();
  kp("#log-download").click();
  expect(await read(saved[1])).toMatch(/メイン.*みんなの発言\n.*相談.*内緒の会話/);
  kp("#log-save").click();
  expect(kp("#log-personal").checked).toBe(false);
  expect(kp("#log-range").value).toBe("current");
  expect(kp("#log-export").open).toBe(true);
  await wait(()=>expect(pl("#chat-tab-create").open).toBe(false));
  toggle();
  await wait(()=>expect(kp(tab)).toBeNull());
  expect(kp("#log-export").open).toBe(false);
  kp("#log-download").click();
  expect(saved).toHaveLength(2);
  expect(kp("#log").textContent).not.toContain("内緒の会話");
  await wait(()=>expect(pl("#chat-tab-create").open).toBe(false));
  pl("#chat-tab-edit").click();
  pl("#chat-tab-delete").click();
  pl("#chat-tab-delete").click();
  await wait(()=>expect(pl(tab)).toBeNull());
  expect(pl("#log").textContent).not.toContain("内緒の会話");
}),15000);

it("本人の変更を他端末と編集中の参加者一覧へ同期し、再入室後も投稿時の名前を残す",()=>withRoom(async({page,wait,edit,invitePlayer,hub,roomId,fetch,headers})=>{
  const actor=await invitePlayer();
  const kp=page("board",undefined,true), pl=page("board",actor), second=page("board",actor);
  await wait(()=>{
    expect(kp(".bd-chat-tab-add")).toBeTruthy();
    expect(pl("#send").disabled).toBe(false);
    expect(second("#speaker").placeholder).toContain("PL（キャラなし）");
  });
  edit(pl("#text"),"変更前");
  pl("#send").click();
  await wait(()=>expect(kp("#log").textContent).toContain("変更前"));
  const revision=(await hub.getRoom(roomId)).revision;
  kp(".bd-chat-tab-add").click();
  const picked=kp("#chat-tab-people input");
  picked.click();
  expect(picked.checked).toBe(true);
  edit(kp("#chat-tab-name"),"相談");
  edit(second("#text"),"書きかけ");
  pl("#rename-open").click();
  edit(pl("#rename-input"),"   ");
  pl("#rename-save").click();
  expect(pl("#rename-error").textContent).toContain("1〜40");
  pl("#rename-cancel").click();
  pl("#rename-open").click();
  expect(pl("#rename-input").value).toBe("PL");
  edit(pl("#rename-input"),"  夏目  ");
  pl("#rename-save").click();
  await wait(()=>{
    expect(pl("#rename").open).toBe(false);
    expect(pl("#who").textContent).toBe("夏目");
    expect(second("#speaker").placeholder).toContain("夏目（キャラなし）");
    expect(kp("#chat-tab-people").textContent).toContain("夏目");
  });
  expect(kp("#chat-tab-name").value).toBe("相談");
  expect(kp("#chat-tab-people input").checked).toBe(true);
  expect(second("#text").value).toBe("書きかけ");
  expect((await hub.getRoom(roomId)).revision).toBe(revision);
  kp("#chat-tab-cancel").click();
  edit(pl("#text"),"変更後");
  pl("#send").click();
  await wait(()=>expect(kp("#log").textContent).toContain("変更後"));
  const again=page("board",actor);
  await wait(()=>{
    expect(again("#who").textContent).toBe("夏目");
    expect(again("#log").textContent).toMatch(/PL.*変更前.*夏目.*変更後/);
  });
  for (const displayName of [123,"a\nb","あ".repeat(41)," "]) {
    const bad=await fetch("/api/me",{method:"PATCH",headers,body:JSON.stringify({displayName})});
    expect(bad.status).toBe(400);
  }
  const own=await fetch("/api/me",{method:"PATCH",headers,body:JSON.stringify({displayName:"進行役",playerId:actor.playerId})});
  expect(own.status).toBe(200);
  expect(kp("#who").textContent).toBe("進行役（KP）");
  expect(again("#who").textContent).toBe("夏目");
  const denied=await hub.fetch(new Request("https://internal/internal/refresh-participants",{method:"POST",headers:{"x-room-id":roomId}}));
  expect(denied.status).toBe(403);
}),15000);

it("発言者は名前を打つ欄: 自分のキャラだけを候補に出し、同じ名前ならそのキャラで発言する",()=>withRoom(async({page,wait,edit,invitePlayer,roomId,playerId,boardId})=>{
  const actor=await invitePlayer();
  const board=page("board"), pl=page("board",actor);
  await wait(()=>{
    expect(board("#send").disabled).toBe(false);
    expect(pl("#send").disabled).toBe(false);
  });
  const speaker=board("#speaker");
  const win=speaker.ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  const key=(el,k)=>{const e=new win.KeyboardEvent("keydown",{key:k,bubbles:true,cancelable:true});el.dispatchEvent(e);return e;};
  expect(speaker.placeholder).toBe("KP（キャラなし）");
  // 空欄で押すと自分のキャラが全部出る。
  speaker.focus();
  expect(board("#speaker-list").hidden).toBe(false);
  expect([...board("#speaker-list").querySelectorAll("[role=option] .bd-speaker-name")].map(o=>o.textContent)).toEqual(["探索者"]);
  // 打った文字を含むキャラが候補に出て、矢印と Enter で選べる。Enter では送らない。
  edit(speaker,"索");
  expect(board("#speaker-list").textContent).toContain("探索者");
  key(speaker,"ArrowDown");
  expect(speaker.getAttribute("aria-activedescendant")).toBe("speaker-opt-0");
  expect(key(speaker,"Enter").defaultPrevented).toBe(true);
  expect(speaker.value).toBe("探索者");
  expect(board("#speaker-list").hidden).toBe(true);
  expect(board("#roll-san").hidden).toBe(false);
  expect(board("#speaker-hint").hidden).toBe(true);
  // 全角・半角と前後の空白は同じとみなす。一字でも違えばキャラなし。
  edit(speaker,"　探索者 ");
  expect(board("#roll-san").hidden).toBe(false);
  edit(speaker,"探索");
  expect(board("#roll-san").hidden).toBe(true);
  expect(board("#speaker-hint").hidden).toBe(true); // 何も出さない。アイコンが変わらないので分かる（夏目 2027-01-02）
  edit(speaker,"探索者");
  edit(board("#text"),"キャラで話す");
  board("#send").click();
  await wait(()=>expect(pl("#log").textContent).toMatch(/探索者\d\d:\d\dキャラで話す/));
  // ほかの人のキャラは候補に出ず、同じ名前を打ってもそのキャラにならない。
  const other=pl("#speaker");
  other.focus();
  expect(pl("#speaker-list").hidden).toBe(true);
  edit(other,"探索者");
  expect(pl("#speaker-list").hidden).toBe(true);
  expect(pl("#speaker-hint").hidden).toBe(true);
  // キャラなしの発言とダイスは、打った名前だけで出る（プレイヤー名は足さない。夏目 12-29、#123）。
  edit(pl("#text"),"名前だけ");
  pl("#send").click();
  await wait(()=>expect(board("#log").textContent).toMatch(/探索者\d\d:\d\d名前だけ/));
  edit(other,"通りすがりの店主");
  edit(pl("#text"),"1D6");
  pl("#send").click();
  await wait(()=>expect([...board("#log").querySelectorAll(".bd-log-item[data-type=dice]")].map(li=>li.textContent).join("")).toContain("通りすがりの店主"));
  expect(board("#log").textContent).not.toMatch(/PL\d\d:\d\d/);
  // 41文字は送らずに知らせる（サーバーと同じ上限）。
  edit(other,"あ".repeat(41));
  edit(pl("#text"),"長すぎる名前");
  pl("#send").click();
  expect(pl("#notice").textContent).toBe("発言者の名前は40文字までです。");
  expect(pl("#text").value).toBe("長すぎる名前");
  // 選んだキャラは部屋と本人ごとにIDだけ端末に残る（#113）。
  expect(win.localStorage.getItem("trpgtools.board.speaker."+JSON.stringify([roomId,playerId]))).toBe(boardId);
}),15000);

it("発言欄で「:」を打つと自分のキャラのステータスを候補に出し、Enter では送らずに選ぶ（#127・#134）",()=>withRoom(async({page,wait,edit,invitePlayer,DB})=>{
  const actor=await invitePlayer();
  const board=page("board"), pl=page("board",actor);
  await wait(()=>{
    expect(board("#send").disabled).toBe(false);
    expect(pl("#send").disabled).toBe(false);
  });
  const win=board("#text").ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  const key=(el,k)=>{const e=new win.KeyboardEvent("keydown",{key:k,bubbles:true,cancelable:true});el.dispatchEvent(e);return e;};
  const list=board("#status-list"), text=board("#text");
  const names=()=>[...list.querySelectorAll("[role=option] .bd-speaker-name")].map(o=>o.textContent);
  // キャラなしでは出ない。
  text.focus();
  edit(text,":");
  expect(list.hidden).toBe(true);
  edit(board("#speaker"),"探索者");
  text.focus();
  edit(text,":");
  expect(list.hidden).toBe(false);
  expect(names()).toEqual([":HP",":MP",":SAN"]);
  // 全角・大文字小文字は区別しない。今の値も添える。
  edit(text,"：ｓ");
  expect(list.hidden).toBe(true);
  edit(text,":ｓ");
  expect(names()).toEqual([":SAN"]);
  expect(list.querySelector(".bd-speaker-note").textContent).toMatch(/^\d+/);
  // Enter は送らずに選ぶ。続きは自分で打つ。
  expect(key(text,"Enter").defaultPrevented).toBe(true);
  expect(text.value).toBe(":SAN");
  expect(list.hidden).toBe(true);
  expect(await DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(0);
  edit(text,":SAN-");
  expect(list.hidden).toBe(true);
  // 矢印で選び、Esc で閉じる。押して選ぶこともできる。
  edit(text,":");
  key(text,"ArrowDown"); key(text,"ArrowDown");
  expect(text.getAttribute("aria-activedescendant")).toBe("status-opt-1");
  expect(key(text,"Escape").defaultPrevented).toBe(true);
  expect(list.hidden).toBe(true);
  edit(text,":h");
  list.querySelector("[role=option]").click();
  expect(text.value).toBe(":HP");
  // 日本語の変換中は出さない。
  edit(text,":");
  text.dispatchEvent(new win.CompositionEvent("compositionstart",{bubbles:true}));
  expect(list.hidden).toBe(true);
  text.dispatchEvent(new win.CompositionEvent("compositionend",{bubbles:true}));
  expect(list.hidden).toBe(false);
  // ほかの人のキャラの名前を打っても、その人の画面には出ない。
  edit(pl("#speaker"),"探索者");
  pl("#text").focus();
  edit(pl("#text"),":");
  expect(pl("#status-list").hidden).toBe(true);
}),15000);

it("名前の欄の左のアイコンを押すと、本人と自分のキャラのアイコンが並び、押したほうで発言する（夏目 12-28）",()=>withRoom(async({page,wait,edit,invitePlayer})=>{
  const actor=await invitePlayer();
  const board=page("board"), pl=page("board",actor);
  await wait(()=>{
    expect(board("#send").disabled).toBe(false);
    expect(pl("#send").disabled).toBe(false);
  });
  const win=board("#speaker").ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  const icon=board("#speaker-icon"), panel=board("#speaker-icons");
  expect(icon.getAttribute("aria-label")).toBe("発言するキャラを切り替える（いま: KP・キャラなし）");
  icon.click();
  expect(panel.hidden).toBe(false);
  expect(icon.getAttribute("aria-expanded")).toBe("true");
  const choices=()=>[...panel.querySelectorAll("button")];
  expect(choices().map(b=>b.getAttribute("aria-label"))).toEqual(["KP（キャラなし）","探索者"]);
  expect(choices().map(b=>b.getAttribute("aria-pressed"))).toEqual(["true","false"]);
  choices()[1].click();
  expect(panel.hidden).toBe(true);
  expect(board("#speaker").value).toBe("探索者");
  expect(icon.getAttribute("aria-label")).toBe("発言するキャラを切り替える（いま: 探索者）");
  expect(board("#roll-san").hidden).toBe(false);
  edit(board("#text"),"アイコンから選んだ");
  board("#send").click();
  await wait(()=>expect(pl("#log").textContent).toMatch(/探索者\d\d:\d\dアイコンから選んだ/));
  // もう一度開くと今のキャラが押された状態。Escape で閉じ、本人に戻すこともできる。
  icon.click();
  expect(choices().map(b=>b.getAttribute("aria-pressed"))).toEqual(["false","true"]);
  panel.dispatchEvent(new win.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
  expect(panel.hidden).toBe(true);
  icon.click();
  choices()[0].click();
  expect(board("#speaker").value).toBe("");
  expect(board("#roll-san").hidden).toBe(true);
  // ほかの人のキャラは出ない（自分のキャラがないPLは本人だけ）。
  pl("#speaker-icon").click();
  expect([...pl("#speaker-icons").querySelectorAll("button")].map(b=>b.getAttribute("aria-label"))).toEqual(["PL（キャラなし）"]);
}),15000);

it("即振りは発言欄を保ち、★・発言者・送り先・秘匿を反映する",()=>withRoom(async({page,wait,edit,invitePlayer,send,boardId})=>{
  const actor=await invitePlayer();
  const board=page("board"), pl=page("board",actor);
  await wait(()=>{
    expect(board("#send").disabled).toBe(false);
    expect(pl("#send").disabled).toBe(false);
  });
  const win=board("#speaker").ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  pl("#log").ownerDocument.defaultView.localStorage.setItem("trpgtools.board.diceSound","off");
  // 発言者は名前を打つ欄（12-25）。自分のキャラ「探索者」と同じ名前を打つとそのキャラで発言する。
  const choose=id=>{
    board("#speaker").value=id===boardId?"探索者":"";
    board("#speaker").dispatchEvent(new win.Event("input"));
  };
  expect(board("#roll-san").hidden).toBe(true);
  choose(boardId);
  expect(board("#roll-san").title).toContain("CCB<=60");
  expect(board("#roll-san").hidden).toBe(false);
  board("#palette-open").click();
  edit(board("#palette-search"),"見張り");
  board(".bd-star").click();
  expect(board("#roll-san").textContent).toBe("正気度判定");
  const key=Object.keys(win.localStorage).find(k=>k.startsWith("trpgtools.board.favorites."));
  expect(win.localStorage.getItem(key)).not.toContain("見張り");
  edit(board("#palette-search"),"");
  expect(board(".bd-palette-line b").textContent).toBe("見張り");
  board(".bd-palette-line").click();
  expect(board("#text").value).toBe("CCB<=35 【見張り】");
  expect(board(".bd-palette-rest")).toBeTruthy();
  edit(board("#text"),"窓の外を見る");
  board(".bd-palette-line").click();
  expect(board("#text").value).toBe("CCB<=35 【見張り】 窓の外を見る");
  board(".bd-palette-line").click();
  expect(board("#text").value).toBe("CCB<=35 【見張り】 窓の外を見る");
  expect(JSON.parse(key.slice("trpgtools.board.favorites.".length))).toHaveLength(2);
  board("#palette-close").click();
  edit(board("#text"),"書きかけ");
  const first=board("#roll-san");
  first.click();
  first.click();
  await wait(()=>{
    expect(pl("#log").textContent).toContain("CCB<=60 【正気度判定】");
    expect(board("#send").disabled).toBe(false);
  });
  expect(pl("#log").querySelectorAll('[data-type="dice"]')).toHaveLength(1);
  expect(board("#text").value).toBe("書きかけ");
  board(".bd-chat-tab-add").click();
  edit(board("#chat-tab-name"),"ひとり");
  board("#chat-tab-ok").click();
  await wait(()=>expect(board("#composer-target").textContent).toContain("ひとり"));
  board("#roll-san").click();
  await wait(()=>expect(board("#log").textContent).toContain("正気度判定"));
  expect(pl("#log").querySelectorAll('[data-type="dice"]')).toHaveLength(1);
  board('[data-tab-id="main"]').click();
  await send("hide-quick",{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:1,secretPresentation:"anonymous"});
  await wait(()=>expect(board("#roll-san")?.title).toContain("SCCB<=60 【正気度判定】"));
  // 秘匿でもボタンの名前は同じ（Issue #107）。秘匿かどうかは送ったあとの公開ボタンで分かる。
  expect(board("#roll-san").textContent).toBe("正気度判定");
  await wait(()=>expect(board("#roll-san").disabled).toBe(false));
  board("#roll-san").click();
  await wait(()=>expect(board("#log").textContent).toContain("SCCB<=60"));
  expect(pl("#log").textContent).not.toContain("SCCB");
  // 見られない人には中身なしの「シークレットダイス」の1行だけが届き、札は付けない（#137、夏目 12-31）。
  await wait(()=>expect(pl("#log").textContent).toContain("シークレットダイス"));
  const placeholder=[...pl("#log").querySelectorAll('[data-type="dice"]')].find(li=>li.textContent.includes("シークレットダイス"));
  expect(placeholder.querySelector(".ce-badge")).toBeNull();
  expect(placeholder.querySelector("button")).toBeNull();
  expect(pl("#dice-pops").textContent).toContain("シークレットダイス");
  expect([...board("#log").querySelectorAll('[data-type="dice"]')].at(-1).querySelector(".ce-badge").textContent).toBe("一部の人だけ");
  choose("");
  expect(board("#roll-san").hidden).toBe(true);
  choose(boardId);
  board("#palette-open").click();
  board(".bd-star").click();
  expect(win.localStorage.getItem(key)).toBeNull();
},{skills:[{id:crypto.randomUUID(),key:null,name:"見張り",specialty:null,category:"exploration",isCustom:true,
  baseValue:25,baseValueAdjustment:-5,occupationPoints:15,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false}]}),15000);

it("キャラの画面の「追加チャットパレット」から貼り付けと同じ画面を開き、保存できる（#123）",()=>withRoom(async({page,wait,edit,DB,boardId})=>{
  const board=page("board");
  await wait(()=>expect(board(".bd-st-icon")).toBeTruthy());
  board(".bd-st-icon").click();
  const menu=[...board("#values-menu").querySelectorAll("button")].find(b=>b.textContent==="追加チャットパレット");
  expect(menu).toBeTruthy();
  menu.click();
  const dialog=board(".bd-palette-paste");
  expect(dialog?.open).toBe(true);
  const [,draft]=dialog.querySelectorAll("textarea");
  edit(draft,"回避 1D100<=50\nこんにちは");
  [...dialog.querySelectorAll("button")].find(b=>b.textContent==="保存").click();
  await wait(()=>expect(board(".bd-palette-paste")).toBeNull());
  const row=await DB.prepare("SELECT additional_palette_json FROM board_characters WHERE id=?").bind(boardId).first();
  expect(JSON.parse(row.additional_palette_json)).toEqual([{name:"回避",expression:"1D100<=50"},{name:"",expression:"こんにちは"}]);
}),15000);

it("盤面SANを0・負数・1000へ変えると即振りと開いたパレットが一緒に切り替わる",()=>withRoom(async({page,wait,send,boardId})=>{
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  const speaker=board("#speaker");
  const win=speaker.ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  speaker.value="探索者";
  speaker.dispatchEvent(new win.Event("input"));
  board("#palette-open").click();
  let revision=1;
  for (const san of [0,-5,1000]) {
    await send("san-"+san,{kind:"board-character:update-values",boardCharacterId:boardId,
      expectedBoardRevision:revision++,patch:{currentValues:{san}},logValues:false});
    const expression=san<=0 ? "1D100 【正気度判定・出目のみ】" : "CCB<=1000 【正気度判定】";
    await wait(()=>{
      expect(board("#roll-san").title).toContain(expression);
      expect(board(".bd-palette-line").title).toBe(expression);
    });
    expect(board("#roll-san").textContent.includes("出目のみ")).toBe(san<=0);
    if (san===-5) {
      await wait(()=>expect(board("#roll-san").disabled).toBe(false));
      board("#roll-san").click();
      await wait(()=>expect(board("#log").textContent).toContain(expression));
      expect(board("#log").textContent).not.toMatch(/成功|失敗/);
    }
  }
}),15000);

it("moves a public token once at release in board units and restores it on reconnect without a map",async()=>{
  await withRoom(async({page,wait,invitePlayer,DB,boardId})=>{
    const kp=page("board"),pl=page("board",await invitePlayer());
    await wait(()=>{expect(kp("button.bd-token")).toBeTruthy();expect(pl("button.bd-token")).toBeTruthy();});
    const token=pl(".bd-token");
    const events=[];
    pl.transport.intercept=c=>{events.push(c.event);return false;};
    token.parentElement.getBoundingClientRect=()=>({width:2000,left:-80,top:20});
    const pointer=(type,x)=>token.dispatchEvent(new token.ownerDocument.defaultView.MouseEvent("pointer"+type,
      {bubbles:true,clientX:x,clientY:200}));
    pointer("down",100);
    pointer("move",300);
    expect(token.style.left).toBe("160px");
    pointer("cancel",300);
    expect(token.style.left).toBe("60px");
    pointer("down",100);
    pointer("move",150);
    expect(events).toHaveLength(0);
    pointer("up",300);
    await wait(()=>expect(kp(".bd-token").style.left).toBe("160px"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({kind:"board-character:move",boardCharacterId:boardId,position:{x:160,y:60}});
    await pl.transport.socket.snapshot();
    expect(pl(".bd-token").style.left).toBe("160px");
    expect(await DB.prepare("SELECT count(*) FROM room_action_history WHERE action='move'").first("count(*)")).toBe(1);
  });
});

it("filters anonymous placements and guards moves, revisions, z order and history independently of sheets",async()=>{
  await withRoom(async({DB,hub,roomId,playerId,boardId,peers,invitePlayer,id,revision})=>{
    const pl=await invitePlayer();
    const socket=(playerId,role)=>{
      const messages=[];
      const s={messages,deserializeAttachment:()=>({v:2,roomId,playerId,role,inviteId:null}),send:m=>messages.push(JSON.parse(m))};
      peers.add(s);
      return s;
    };
    const owner=socket(playerId,"kp"),other=socket(pl.playerId,"player"),watch=socket(playerId,"spectator");
    const room=()=>hub.getRoom(roomId);
    const issue=async(peer,event,expectedRevision)=> {
      peer.messages.length=0;
      await hub.webSocketMessage(peer,JSON.stringify({type:"room:command",expectedRevision:expectedRevision??(await room()).revision,commandId:crypto.randomUUID(),event}));
      return peer.messages[0];
    };
    const move=async(peer,patch={})=>{
      const r=await room();
      return issue(peer,{kind:"board-character:move",boardCharacterId:boardId,expectedRoomRevision:r.revision,
        expectedPositionRevision:r.placements[boardId].positionRevision,zIndex:0,...patch},r.revision);
    };
    expect((await move(watch)).code).toBe("FORBIDDEN");
    await DB.prepare("UPDATE library_characters SET visibility='creator' WHERE id=?").bind(id).run();
    expect((await move(other)).code).toBe("FORBIDDEN");
    await DB.prepare("UPDATE library_characters SET visibility='everyone' WHERE id=?").bind(id).run();
    expect((await move(owner,{expectedRoomRevision:0})).code).toBe("REVISION_CONFLICT");
    expect((await move(owner,{expectedPositionRevision:1})).code).toBe("REVISION_CONFLICT");
    expect((await move(owner,{position:{x:0,y:"0"}})).code).toBe("INVALID_POSITION");
    expect((await move(owner)).event.placement).toEqual({position:{x:60,y:60},zIndex:0,positionRevision:1});
    expect((await move(owner)).type).toBe("room:ack");
    expect((await room()).boardCharacters[boardId].boardRevision).toBe(1);
    await move(owner,{position:{x:330,y:100}});
    for(const asset of ["map1","map2"]){
      await DB.prepare("INSERT INTO player_assets VALUES(?,?,?, 'map.png','image/png',1,1,0,'t')").bind(asset,playerId,asset).run();
      const result=await issue(owner,{kind:"room:patch",patch:{mapAssetId:asset}});
      expect(result.event.patch.mapAssetId).toBe(asset);
      expect((await room()).placements[boardId].position).toEqual({x:330,y:100});
    }
    await issue(owner,{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:1,secretPresentation:"anonymous"});
    other.messages.length=0;
    for(let x=1;x<=6;x++) expect((await move(owner,{position:{x,y:-30}})).event.placement.position.x).toBe(x);
    expect(other.messages).toEqual([]);
    expect((await hub.snapshot(await room(),pl.playerId,"player")).placements).toEqual({});
    expect((await move(other)).code).toBe("FORBIDDEN");
    expect(await DB.prepare("SELECT count(*) AS total FROM room_action_history WHERE room_id=?").bind(roomId).first("total")).toBe(5);
    expect(await DB.prepare("SELECT count(*) AS total FROM asset_references WHERE target_type='history'").first("total")).toBe(0);
    await issue(owner,{kind:"board-character:remove",boardCharacterId:boardId});
    expect((await room()).placements).toEqual({});
    await issue(owner,{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:id,revision,displayNameOverride:null}});
    expect((await room()).placements[boardId]).toEqual({position:{x:60,y:110},zIndex:100,positionRevision:0});
  });
},15000);

it("shows a dead character's token in grayscale with a red border, like the portrait", async () => {
  await withRoom(async ({ DB, boardId, page, wait }) => {
    const board = page("board");
    await wait(() => expect(board("button.bd-token")).toBeTruthy());
    expect(board(".bd-token").classList.contains("bd-token-dead")).toBe(false);
    await DB.prepare("UPDATE board_characters SET snapshot_json=json_set(snapshot_json,'$.status','dead') WHERE id=?").bind(boardId).run();
    await board.transport.socket.snapshot();
    await wait(() => expect(board(".bd-token").classList.contains("bd-token-dead")).toBe(true));
    expect(board(".bd-portrait").classList.contains("bd-portrait-dead")).toBe(true);
    expect(board(".bd-st").classList.contains("bd-st-dead")).toBe(true);
  });
}, 15000);

it("keeps an old off-board position in D1 until the first move from its displayed edge", async () => {
  await withRoom(async ({ DB, boardId, page, wait }) => {
    await DB.prepare("UPDATE board_placements SET x=9000,y=-8000 WHERE board_id=?").bind(boardId).run();
    const stored = () => DB.prepare("SELECT x,y,position_revision FROM board_placements WHERE board_id=?").bind(boardId).first();
    const board = page("board");
    await wait(() => expect(board("button.bd-token")).toBeTruthy());
    const token = board("button.bd-token");
    expect([token.style.left, token.style.top]).toEqual(["1680px", "-498.75px"]);
    expect(await stored()).toEqual({x:9000, y:-8000, position_revision:0});
    token.dispatchEvent(new token.ownerDocument.defaultView.KeyboardEvent("keydown", {key:"ArrowDown", shiftKey:true}));
    await wait(() => expect(board("button.bd-token")?.style.top).toBe("-448.75px"));
    await wait(() => expect(board("button.bd-token")).not.toBe(token));
    expect(await stored()).toEqual({x:1680, y:-448.75, position_revision:1});
    await board.transport.socket.snapshot();
    expect(board("button.bd-token").style.top).toBe("-448.75px");
  });
}, 15000);

// 発言者の欄の候補の数（欄を開いて数え、閉じる）と、名前を打って選ぶ操作。
function speakerOf(p){
  const input=p("#speaker"), w=input.ownerDocument.defaultView;
  return {
    input,
    count(){
      input.dispatchEvent(new w.Event("focus"));
      const n=p("#speaker-list").hidden?0:p("#speaker-list").querySelectorAll("[role=option]").length;
      input.dispatchEvent(new w.Event("blur"));
      return n;
    },
    type(name){ input.value=name; input.dispatchEvent(new w.Event("input")); },
  };
}

it("選んでいたキャラが盤面から外れたら本人に戻して下書きと選択を消し、戻っても復元しない",()=>withRoom(async({page,wait,roomId,playerId,hub,edit})=>{
  // 名前入力では自分のキャラだけを選べるので、自分のキャラが盤面から外れた場合で確かめる（#113 の発言権を失った場合に当たる）。
  const board=page("board");
  const sp=speakerOf(board);
  const win=sp.input.ownerDocument.defaultView;
  await wait(()=>expect(sp.count()).toBe(1));
  sp.type("探索者");
  board("#palette-open").click();
  expect(board("#roll-san").hidden).toBe(false);
  expect(board(".bd-palette-line")).toBeTruthy();
  const key="trpgtools.board.speaker."+JSON.stringify([roomId,playerId]);
  expect(win.localStorage.getItem(key)).toBeTruthy();
  edit(board("#palette-search"),"正気度");
  edit(board("#text"),"S1D100 書きかけ");
  const room=await hub.getRoom(roomId);
  const state=await hub.snapshot(room,playerId,"kp");
  board.transport.socket.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:{...state,boardCharacters:{}}}));
  await wait(()=>expect(sp.count()).toBe(0));
  expect(sp.input.value).toBe("");
  expect(board("#roll-san").hidden).toBe(true);
  expect(board(".bd-palette-line")).toBeNull();
  expect(board("#text").value).toBe("");
  expect(board("#palette-search").value).toBe("");
  expect(win.localStorage.getItem(key)).toBeNull();
  expect(board("#speaker-icon").textContent).toBe("K");
  await board.transport.socket.snapshot();
  await wait(()=>expect(sp.count()).toBe(1));
  expect(sp.input.value).toBe("");
  expect(board("#text").value).toBe("");
}),15000);

it("別の名前を打っている途中にキャラが外れても、打った名前と下書きは残す",()=>withRoom(async({page,wait,roomId,playerId,hub,edit})=>{
  const board=page("board");
  const sp=speakerOf(board);
  await wait(()=>expect(sp.count()).toBe(1));
  sp.type("探索者");
  sp.type("通りすがり");
  edit(board("#text"),"名前だけの発言");
  const room=await hub.getRoom(roomId);
  const state=await hub.snapshot(room,playerId,"kp");
  board.transport.socket.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:{...state,boardCharacters:{}}}));
  await wait(()=>expect(sp.count()).toBe(0));
  expect(sp.input.value).toBe("通りすがり");
  expect(board("#text").value).toBe("名前だけの発言");
  // 外れたキャラの記録は消す（戻ってきても選び直さない）。
  expect(sp.input.ownerDocument.defaultView.localStorage.getItem("trpgtools.board.speaker."+JSON.stringify([roomId,playerId]))).toBeNull();
}),15000);

it("発言者の欄を打ちかけても保存した選択は消さず、空にしたときだけ消す",()=>withRoom(async({page,wait,roomId,playerId,boardId})=>{
  const board=page("board");
  const sp=speakerOf(board);
  const storage=sp.input.ownerDocument.defaultView.localStorage;
  const key="trpgtools.board.speaker."+JSON.stringify([roomId,playerId]);
  await wait(()=>expect(sp.count()).toBe(1));
  sp.type("探索者");
  expect(storage.getItem(key)).toBe(boardId);
  sp.type("探索");
  expect(storage.getItem(key)).toBe(boardId);
  sp.type("探索者");
  expect(storage.getItem(key)).toBe(boardId);
  sp.type("通りすがり");
  expect(storage.getItem(key)).toBe(boardId);
  sp.type(" ");
  expect(storage.getItem(key)).toBeNull();
}),15000);

it("発言者は部屋と本人ごとにIDだけ復元し、別タブの選択や再投入で勝手に切り替えない",()=>withRoom(async({page,wait,edit,invitePlayer,roomId,playerId,boardId,hub})=>{
  const actor=await invitePlayer();
  const key="trpgtools.board.speaker."+JSON.stringify([roomId,playerId]);
  const otherRoom="trpgtools.board.speaker."+JSON.stringify(["another",playerId]);
  const seed=w=>{
    w.localStorage.setItem(otherRoom,boardId);
    w.sessionStorage.setItem("trpgtools.board.speaker",boardId);
  };
  const first=page("board",undefined,false,seed);
  const fs=speakerOf(first);
  await wait(()=>expect(fs.count()).toBe(1));
  expect(fs.input.value).toBe("");
  const win=fs.input.ownerDocument.defaultView;
  fs.type("探索者");
  expect(win.localStorage.getItem(key)).toBe(boardId);
  edit(first("#text"),"退出前の下書き");
  first("#logout").click();
  expect(fs.input.value).toBe("");
  expect(first("#text").value).toBe("");
  const restore=w=>w.localStorage.setItem(key,win.localStorage.getItem(key));
  const board=page("board",undefined,false,restore),other=page("board",actor,false,restore);
  const bs=speakerOf(board), os=speakerOf(other);
  await wait(()=>{
    expect(bs.input.value).toBe("探索者");
    expect(os.input.placeholder).toContain("キャラなし");
  });
  // 別の人の端末記録は使わない。自分のキャラがないので候補もない。
  expect(os.count()).toBe(0);
  expect(os.input.value).toBe("");
  expect(board("#roll-san").hidden).toBe(false);
  const w=bs.input.ownerDocument.defaultView;
  edit(board("#text"),"手動の切替では保持");
  bs.type("");
  expect(w.localStorage.getItem(key)).toBeNull();
  w.localStorage.setItem(key,boardId);
  await board.transport.socket.snapshot();
  expect(bs.input.value).toBe("");
  expect(board("#text").value).toBe("手動の切替では保持");
  bs.type("探索者");
  w.localStorage.setItem(key,"other-tab");
  const room=await hub.getRoom(roomId);
  const state=await hub.snapshot(room,playerId,"kp");
  board.transport.socket.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:{...state,boardCharacters:{}}}));
  expect(w.localStorage.getItem(key)).toBe("other-tab");
  expect(board("#text").value).toBe("");
  await board.transport.socket.snapshot();
  expect(bs.input.value).toBe("");
}),15000);

it("端末保存が使えなくても発言者を選んで再接続できる",()=>withRoom(async({page,wait,boardId})=>{
  const board=page("board",undefined,false,w=>{
    Object.defineProperty(w,"localStorage",{get(){throw new w.DOMException("unavailable","SecurityError");}});
  });
  const sp=speakerOf(board);
  await wait(()=>expect(sp.count()).toBe(1));
  sp.type("探索者");
  expect(board("#roll-san").hidden).toBe(false);
  await board.transport.socket.snapshot();
  expect(sp.input.value).toBe("探索者");
}),15000);

it("発言欄のステータス操作で盤面だけを変更し、盤面とキャラ庫の未反映バッジを更新する", ()=>withRoom(async({page,wait,edit,stored,DB})=>{
  const board=page("board"), library=page("characters");
  await wait(()=>{expect(board(".bd-st-icon")).toBeTruthy();expect(library(".sync-open")).toBeTruthy();});
  const input=board("#text"), sent=[];
  board.transport.intercept=cmd=>{sent.push(cmd.event);return false;};
  edit(input,":SAN-1d6");
  board("#send").click();
  expect(input.value).toBe(":SAN-1d6");
  expect(board("#notice").textContent).toBe("ステータス操作の対象キャラクターが選択されていません。");
  edit(board("#speaker"),"探索者");
  edit(input,":SAN=bad");
  board("#send").click();
  expect(input.value).toBe(":SAN=bad");
  expect(sent).toEqual([]);
  edit(input,":SAN=1000000001");
  board("#send").click();
  await wait(()=>expect(board("#send").disabled).toBe(false));
  expect(input.value).toBe(":SAN=1000000001");
  expect(await stored()).toEqual([60,60]);
  sent.length=0;
  edit(input,":SAN=60-2d1 ダメージ");
  board("#send").click();
  await wait(()=>expect(library(".sync-badge")).toBeTruthy());
  expect(sent[0]).toMatchObject({kind:"board-character:status-command",text:":SAN=60-2d1 ダメージ",expectedBoardRevision:1});
  expect(input.value).toBe("");
  expect(await stored()).toEqual([58,60]);
  expect((await DB.prepare("SELECT type,content,chat_tab_id FROM logs").all()).results)
    .toEqual([{type:"status",content:"SAN: 60 → 58（2D1[1,1]） ダメージ",chat_tab_id:null}]);
  board(".bd-st-icon").click();
  await wait(()=>expect(board("#values-menu .sync-badge")).toBeTruthy());
}));

it("限定タブではステータス操作を発言にもメインへの変更にもせず入力を残す",()=>withRoom(async({page,wait,edit,stored})=>{
  const board=page("board",undefined,true);
  await wait(()=>expect(board(".bd-chat-tab-add")).toBeTruthy());
  board(".bd-chat-tab-add").click();
  edit(board("#chat-tab-name"),"相談");
  board("#chat-tab-ok").click();
  await wait(()=>expect(board('#chat-tabs [data-tab-id]:not([data-tab-id="main"])')?.getAttribute("aria-selected")).toBe("true"));
  const sent=[];
  board.transport.intercept=cmd=>{sent.push(cmd.event);return false;};
  edit(board("#speaker"),"探索者");
  edit(board("#text"),"/ var 目標値 50");
  board("#send").click();
  expect(board("#notice").textContent).toContain("メイン");
  expect(board("#text").value).toBe("/ var 目標値 50");
  edit(board("#text"),":SAN-1d6");
  board("#send").click();
  expect(board("#notice").textContent).toContain("メイン");
  expect(board("#text").value).toBe(":SAN-1d6");
  expect(sent).toEqual([]);
  expect(await stored()).toEqual([60,60]);
}));

it("コロンで始まる普通の発言を送り、全角のステータス入力は操作しない",()=>withRoom(async({page,wait,edit,stored,DB})=>{
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  const input=board("#text");
  const chat=[":)",":そうだね","：SAN-1d6",":未知-1"];
  for(const text of chat){
    if(text===":未知-1")edit(board("#speaker"),"探索者");
    edit(input,text);
    board("#send").click();
    await wait(()=>expect(input.value).toBe(""));
  }
  edit(board("#speaker"),"探索者");
  for(const text of [":ＳＡＮ-1",":SAN-１ｄ６",":SAN－1"]){
    edit(input,text);
    board("#send").click();
    expect(board("#notice").textContent).toContain("ステータス名と式");
    expect(input.value).toBe(text);
    expect(board("#send").disabled).toBe(false);
  }
  expect((await DB.prepare("SELECT type,content FROM logs ORDER BY sequence").all()).results)
    .toEqual(chat.map(content=>({type:"chat",content})));
  expect(await stored()).toEqual([60,60]);
}));

it("駒JSONの変換、下書きの修正、明示保存、追加行と技能の再選択送信を盤面で確認する",()=>withRoom(async({page,wait,edit,DB,stored})=>{
  const board=page("board");
  board("#log").ownerDocument.defaultView.localStorage.setItem("trpgtools.board.diceSound","off");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  edit(board("#speaker"),"探索者");
  board("#palette-open").click();
  board("#palette-paste").click();
  const dialog=board(".bd-palette-paste");
  const [source,draft]=dialog.querySelectorAll("textarea");
  const [append,,save]=dialog.querySelectorAll("button");
  edit(draft,"前 1D4");
  edit(source,"1D6\n//HP=3");
  append.click();
  expect(dialog.querySelector("[role=alert]").textContent).toContain("2行目");
  expect(draft.value).toBe("前 1D4");
  save.click();
  expect(dialog.open).toBe(true);
  const chat="おはよう  みんな";
  edit(source,JSON.stringify({kind:"character",data:{name:"無視",commands:chat+"\n"+chat+"\n:SAN-1d1 ダメージ"}}));
  append.click();
  expect(draft.value).toBe("前 1D4\n| "+chat+"\n| "+chat+"\nダメージ :SAN-1d1");
  expect(await DB.prepare("SELECT additional_palette_json FROM board_characters").first("additional_palette_json")).toBe("[]");
  save.click();
  const lines=()=>[...board("#palette-list").querySelectorAll(".bd-palette-line")];
  const pick=(command,n=0)=>lines().filter(b=>b.title===command)[n].click();
  await wait(()=>expect(lines().filter(b=>b.title===chat)).toHaveLength(2));
  const input=board("#text");
  edit(input,"書きかけ");
  pick(chat);
  expect(input.value).toBe("書きかけ");
  edit(input,"");
  pick(chat);
  expect(input.value).toBe(chat);
  pick(chat,1);
  edit(input,chat+"修正");
  edit(input,chat);
  pick(chat,1);
  expect(board("#send").disabled).toBe(false);
  expect(await DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(0);
  pick(chat,1);
  await wait(()=>expect(board("#log").textContent).toContain(chat));
  expect(input.value).toBe("");
  pick(":SAN-1d1");
  expect(input.value).toBe(":SAN-1d1");
  pick(":SAN-1d1");
  await wait(()=>expect(lines().some(b=>b.title==="CCB<=59 【正気度判定】")).toBe(true));
  expect(await stored()).toEqual([59,60]);
  const command="CCB<=59 【正気度判定】";
  pick(command);
  expect(input.value).toBe(command);
  pick(command);
  await wait(()=>expect(board("#log").textContent).toContain(command));
  expect((await DB.prepare("SELECT type FROM logs ORDER BY sequence").all()).results.map(r=>r.type)).toEqual(["chat","status","dice"]);
}),15000);

it("再選択の送信はタブや発言者を往復した後と入力を直した後には発生しない",()=>withRoom(async({page,wait,edit,send,boardId,DB})=>{
  await send("paste-before",{kind:"board-character:set-palette",boardCharacterId:boardId,expectedBoardRevision:1,text:"| 確認中"});
  const board=page("board",undefined,true);
  await wait(()=>expect(board(".bd-chat-tab-add")).toBeTruthy());
  board(".bd-chat-tab-add").click();
  edit(board("#chat-tab-name"),"相談");
  board("#chat-tab-ok").click();
  const tab='#chat-tabs [data-tab-id]:not([data-tab-id="main"])';
  await wait(()=>expect(board(tab)?.getAttribute("aria-selected")).toBe("true"));
  edit(board("#speaker"),"探索者");
  board("#palette-open").click();
  const pick=()=>board('.bd-palette-line[title="確認中"]').click();
  pick();
  board('[data-tab-id="main"]').click();
  board(tab).click();
  pick();
  expect(board("#send").disabled).toBe(false);
  edit(board("#speaker"),"本人");
  edit(board("#speaker"),"探索者");
  pick();
  expect(board("#send").disabled).toBe(false);
  edit(board("#text"),"変更後");
  pick();
  expect(board("#text").value).toBe("変更後");
  expect(await DB.prepare("SELECT count(*) n FROM logs").first("n")).toBe(0);
  edit(board("#text"),"");
  pick(); pick(); pick();
  await wait(()=>expect(board("#log").textContent).toContain("確認中"));
  expect(await DB.prepare("SELECT count(*) n FROM logs WHERE chat_tab_id IS NOT NULL").first("n")).toBe(1);
}));

it("貼り付け中に別の更新があったら下書きを残して保存を拒否する",()=>withRoom(async({page,wait,edit,send,boardId,DB})=>{
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  edit(board("#speaker"),"探索者");
  board("#palette-open").click();
  board("#palette-paste").click();
  const dialog=board(".bd-palette-paste");
  const draft=dialog.querySelectorAll("textarea")[1];
  edit(draft,"| 手元の行");
  await send("other",{kind:"board-character:set-palette",boardCharacterId:boardId,expectedBoardRevision:1,text:"| 別端末の行"});
  await wait(()=>expect(board('.bd-palette-line[title="別端末の行"]')).toBeTruthy());
  dialog.querySelector(".ce-primary").click();
  await wait(()=>expect([...dialog.querySelectorAll("[role=alert]")].map(e=>e.textContent)).toEqual(["",expect.stringContaining("先に")]));
  expect(draft.value).toBe("| 手元の行");
  expect(await DB.prepare("SELECT additional_palette_json FROM board_characters").first("additional_palette_json")).toBe(JSON.stringify([{name:"",expression:"別端末の行"}]));
  board("#logout").click();
  expect(board(".bd-palette-paste")).toBeNull();
}));

it("貼り付け欄の未反映入力と全消去の取消を保護し、確認後だけ追加行を消す",()=>withRoom(async({page,wait,edit,send,boardId,DB})=>{
  await send("seed-palette",{kind:"board-character:set-palette",boardCharacterId:boardId,expectedBoardRevision:1,text:"| あいさつ\n判定 1D6"});
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  edit(board("#speaker"),"探索者");
  board("#palette-open").click();
  board("#palette-paste").click();
  const dialog=board(".bd-palette-paste");
  const [source,draft]=dialog.querySelectorAll("textarea");
  const save=dialog.querySelector(".ce-primary");
  const sent=[];
  board.transport.intercept=cmd=>{sent.push(cmd.event);return false;};
  edit(draft,"　\n ");
  edit(source,"まだ追加していない行");
  save.click();
  expect(board(".ce-confirm")).toBeNull();
  edit(source,"");
  save.click();
  expect(board(".ce-confirm").textContent).toBe("この駒の追加パレットを全2件消去しますか？元に戻せません。編集に戻るすべて消去");
  answer(board,"編集に戻る");
  await Promise.resolve();
  expect(sent).toEqual([]);
  expect(dialog.open).toBe(true);
  expect(draft.value).toBe("　\n ");
  save.click();
  answer(board,"すべて消去");
  await wait(()=>expect(board('.bd-palette-line[title="あいさつ"]')).toBeNull());
  expect(sent).toEqual([{kind:"board-character:set-palette",boardCharacterId:boardId,expectedBoardRevision:2,text:""}]);
  expect(await DB.prepare("SELECT additional_palette_json FROM board_characters").first("additional_palette_json")).toBe("[]");
  expect(board('.bd-palette-line[title="CCB<=60 【正気度判定】"]')).toBeTruthy();
}));

it("ルーム変数の一覧とメインの通知がPLにも届き、次のロールに最新値を使う",()=>withRoom(async({page,wait,edit,invitePlayer,DB})=>{
  const pl = page("board",await invitePlayer());
  const kp = page("board");
  for (const board of [pl,kp]) {
    board("#log").ownerDocument.defaultView.localStorage.setItem("trpgtools.board.diceSound","off");
    await wait(()=>expect(board("#send").disabled).toBe(false));
  }
  edit(pl("#text"),"/ var 目標値 40");
  pl("#send").click();
  expect(pl("#notice").textContent).toContain("KPだけ");
  pl("#room-variables").click();
  expect(pl("#variable-list ol").textContent).toContain("まだルーム変数はありません");
  const send = async (text, ok) => {
    edit(kp("#text"),text);
    kp("#send").click();
    if (ok) answer(kp,ok);
    await wait(()=>expect(kp("#text").value).toBe(""));
  };
  await send("/ var 目標値 10");
  await send("/ var 目標値 20");
  await wait(()=>{
    expect(pl("#variable-list ol").textContent).toBe("目標値　20");
    expect(pl("#log").textContent).toContain('Updated room variable "目標値" (10 → 20).');
  });
  pl("#variable-list").close();
  edit(pl("#text"),"1D1+{目標値}");
  pl("#send").click();
  await wait(()=>expect(pl("#log").textContent).toContain("＞ 21"));
  await send("/ var 補正 {目標値} + 1D6");
  expect(await DB.prepare("SELECT COUNT(*) FROM dice_commands").first("COUNT(*)")).toBe(1);
  edit(kp("#text"),"/ var 目標値");
  kp("#send").click();
  expect(kp(".ce-confirm").textContent).toBe("ルーム変数「目標値」を削除しますか？今の値　20\n参照している変数　補正\nキャラにも値がない場合は0になります。やめる削除する");
  answer(kp,"やめる");
  await Promise.resolve();
  expect(kp("#text").value).toBe("/ var 目標値");
  // 確認を出しているあいだに変数が変わったら、古い内容のまま消さない。
  const other=page("board");
  await wait(()=>expect(other("#send").disabled).toBe(false));
  kp("#send").click();
  edit(other("#text"),"/ var 目標値 21");
  other("#send").click();
  await wait(()=>expect(kp("#log").textContent).toContain('(20 → 21)'));
  answer(kp,"削除する");
  await wait(()=>expect(kp("#notice").textContent).toContain("確認しているあいだに変数が変わりました"));
  expect(kp("#text").value).toBe("/ var 目標値");
  await send("/ var 目標値","削除する");
  await wait(()=>expect(pl("#log").textContent).toContain('Deleted room variable "目標値".'));
  expect((await DB.prepare("SELECT name,expression FROM room_variables").all()).results).toEqual([{name:"補正",expression:"{目標値}+1D6"}]);
  for(const [text,reason] of [["/var X 1","1行"],["/ VAR X 1","1行"],["/ var X abc","数値"],["/ var 目標値 {補正}","循環"]]){
    edit(kp("#text"),text);
    kp("#send").click();
    await wait(()=>expect(kp("#notice").textContent).toContain(reason));
    expect(kp("#text").value).toBe(text);
  }
  expect(await DB.prepare("SELECT COUNT(*) AS n FROM logs WHERE type='chat'").first("n")).toBe(0);
  await send("/ var 倍率 0.5");
  edit(pl("#text"),"1D1+{倍率}*3*2");
  pl("#send").click();
  await wait(()=>expect(pl("#log").textContent).toContain("＞ 4"));
  await send("/ var 回数 2");
  await send("/ var ダメージ {回数}D6");
  edit(kp("#text"),"/ var 回数 0");
  kp("#send").click();
  await wait(()=>expect(kp("#notice").textContent).toContain("数値"));
  expect(await DB.prepare("SELECT expression FROM room_variables WHERE name='回数'").first("expression")).toBe("2");
}),15000);

it("KPのルーム変数管理で追加・変更・複数削除し、PLには一覧とログだけを届ける",()=>withRoom(async({page,wait,edit,invitePlayer,DB})=>{
  const kp=page("board"), pl=page("board",await invitePlayer());
  for(const board of [kp,pl]){
    await wait(()=>expect(board("#send").disabled).toBe(false));
    board("#room-variables").click();
  }
  expect(pl("#variable-list .ce-primary-soft")).toBeNull();
  kp("#variable-list .ce-primary-soft").click();
  const win=kp("#variable-name").ownerDocument.defaultView;
  const save=async(name,value)=>{
    edit(kp("#variable-name"),name);
    edit(kp("#variable-value"),value);
    kp("#variable-list button[type=submit]").click();
    await wait(()=>expect(kp("#variable-value").value).toBe(""));
  };
  await save("A","3");
  await save("B","{A}+1");
  await save("C","{A}+2");
  kp('[aria-label="Aを編集"]').click();
  expect(kp("#variable-value").value).toBe("3");
  await save("A","4");
  await wait(()=>expect(pl("#variable-list ol").textContent).toContain("A　4"));
  expect(pl("#variable-list input")).toBeNull();
  const remove=()=>kp("#variable-list .bd-variable-bottom > .ce-danger").click();
  const bottom=label=>[...kp("#variable-list .bd-variable-bottom").children].find(b=>!b.hidden&&b.textContent===label);
  // ふだんはチェックボックスを出さず、「選択削除」で選ぶモードに入る（夏目 12-31）。
  expect(kp('[aria-label="Aを選択"]')).toBeNull();
  expect(kp("#variable-list .bd-variable-bottom > .ce-danger").hidden).toBe(true);
  bottom("選択削除").click();
  expect(kp('[aria-label="Aを編集"]')).toBeNull();
  expect(kp("#variable-list .bd-variable-form").disabled).toBe(true);
  bottom("キャンセル").click();
  expect(kp('[aria-label="Aを選択"]')).toBeNull();
  expect(kp("#variable-list .bd-variable-form").disabled).toBe(false);
  bottom("選択削除").click();
  for (const name of ["A","B"]) kp('[aria-label="'+name+'を選択"]').click();
  expect(bottom("選択した2件を削除")).toBeTruthy();
  remove();
  expect(kp(".ce-confirm").textContent).toContain("ルーム変数を2件削除しますか？");
  expect(kp(".ce-confirm").textContent).toContain("参照している変数　C");
  answer(kp,"やめる");
  await Promise.resolve();
  expect(kp("#variable-list ol").children).toHaveLength(3);
  remove();
  answer(kp,"削除する");
  await wait(()=>expect(pl("#variable-list ol").textContent).toBe("C　{A}+2"));
  expect(pl("#log").textContent).toContain('Deleted room variables "A", "B".');
  await wait(()=>expect(kp("#variable-list fieldset").disabled).toBe(false));
  // 削除が終わるとふだんの行に戻り、行ごとの「削除」が使える。
  await wait(()=>expect(kp('[aria-label="Cを削除"]')).toBeTruthy());
  kp('[aria-label="Cを削除"]').click();
  answer(kp,"削除する");
  await wait(()=>expect(pl("#variable-list ol").textContent).toContain("まだルーム変数はありません"));
  expect(await DB.prepare("SELECT COUNT(*) AS n FROM room_variables").first("n")).toBe(0);
}),15000);

it("ほかのKP画面で変わった変数を古い下書きで上書きせず削除選択も解除する",()=>withRoom(async({page,wait,edit,DB})=>{
  const kp=page("board"), other=page("board");
  for(const board of [kp,other]) await wait(()=>expect(board("#send").disabled).toBe(false));
  const change=async value=>{
    edit(other("#text"),"/ var 目標値 "+value);
    other("#send").click();
    await wait(()=>expect(other("#text").value).toBe(""));
  };
  await change(40);
  kp("#room-variables").click();
  kp("#variable-list .ce-primary-soft").click();
  kp('[aria-label="目標値を編集"]').click();
  edit(kp("#variable-value"),"55");
  const bottom=label=>[...kp("#variable-list .bd-variable-bottom").children].find(b=>!b.hidden&&b.textContent===label);
  bottom("選択削除").click();
  kp('[aria-label="目標値を選択"]').click();
  await change(60);
  await wait(()=>expect(kp('[aria-label="目標値を選択"]').checked).toBe(false));
  bottom("キャンセル").click();
  kp("#variable-list button[type=submit]").click();
  expect(kp("#variable-list [role=alert]").textContent).toContain("選び直して");
  expect(kp("#variable-value").value).toBe("55");
  expect(await DB.prepare("SELECT expression FROM room_variables").first("expression")).toBe("60");
}),15000);

it("変数の並べ替えと空白入りの改名を全員に同期し、旧名への参照は残す",()=>withRoom(async({page,wait,edit,invitePlayer,DB})=>{
  const actor=await invitePlayer();
  const kp=page("board"), pl=page("board",actor);
  for(const board of [kp,pl]){
    await wait(()=>expect(board("#send").disabled).toBe(false));
    board("#room-variables").click();
  }
  kp("#variable-list .ce-primary-soft").click();
  const win=kp("#variable-name").ownerDocument.defaultView;
  const submit=()=>kp("#variable-list button[type=submit]").click();
  const save=async(name,value)=>{
    edit(kp("#variable-name"),name);
    edit(kp("#variable-value"),value);
    submit();
    await wait(()=>expect(kp("#variable-value").value).toBe(""));
  };
  const labels=board=>[...board("#variable-list ol").querySelectorAll("strong")].map(el=>el.textContent);
  await save("敵 HP","10");
  await save("補正","{敵 HP}+1");
  expect(kp('[aria-label="敵 HPを上へ"]').disabled).toBe(true);
  kp('[aria-label="補正を上へ"]').click();
  await wait(()=>expect(labels(pl)).toEqual(["補正","敵 HP"]));
  expect(await DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(2);
  kp('[aria-label="敵 HPを編集"]').click();
  edit(kp("#variable-name"),"敵 残りHP");
  submit();
  expect(kp(".ce-confirm").textContent).toContain("参照している変数　補正");
  answer(kp,"編集に戻る");
  await Promise.resolve();
  expect(labels(pl)).toEqual(["補正","敵 HP"]);
  submit();
  answer(kp,"名前を変える");
  await wait(()=>expect(labels(pl)).toEqual(["補正","敵 残りHP"]));
  await save("追加","1");
  const rejoined=page("board",actor);
  await wait(()=>expect(rejoined("#send").disabled).toBe(false));
  rejoined("#room-variables").click();
  expect(labels(rejoined)).toEqual(["補正","敵 残りHP","追加"]);
  expect(rejoined("#variable-list ol").textContent).toContain("{敵 HP}+1");
  expect(await DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(4);
  edit(kp("#variable-name"),"超過");
  edit(kp("#variable-value"),"1D6+1000000000000.000001");
  submit();
  await wait(()=>expect(kp("#variable-list [role=alert]").textContent).toContain("1兆"));
  expect(kp("#variable-value").value).toBe("1D6+1000000000000.000001");
  for (const board of [kp,pl,rejoined]) board("#log").ownerDocument.defaultView.localStorage.setItem("trpgtools.board.diceSound","off");
  rejoined("#variable-list").close();
  edit(rejoined("#text"),"1D1+{敵 残りHP}+{補正}");
  rejoined("#send").click();
  // New name resolves to 10; the unchanged definition of 補正 resolves the old name to 0.
  await wait(()=>expect(rejoined("#log").textContent).toContain("＞ 12"));
}),15000);

it("KPが盤面から招待し、同じPLのリンクを再発行・無効化する",async()=>{
  await withRoom(async({page,wait,DB,fetch,roomId,headers})=>{
    let copied="";
    const board=page("board",undefined,false,w=>{
      Object.defineProperty(w.navigator,"clipboard",{value:{writeText:async value=>{copied=value;}}});
    });
    await wait(()=>expect(board("#invite-open").hidden).toBe(false));
    board("#invite-open").click();
    const submit=()=>board("#invite-manager button[type=submit]");
    const ready=()=>wait(()=>expect(submit()?.disabled).toBe(false));
    await ready();
    board("#invite-name").value="  参加者  ";
    submit().click();
    submit().click();
    await ready();
    board(".bd-invite-result .ce-primary").click();
    const original=copied;
    const token=url=>new URLSearchParams(new URL(url).hash.slice(1)).get("invite");
    expect(token(original)).toBeTruthy();
    const consume=async url=>fetch("/api/invites/consume",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:token(url)})});
    const listUrl="/api/rooms/"+roomId+"/invites";
    const list=async()=> (await (await fetch(listUrl,{headers})).json()).data;
    const first=await list();
    expect(first).toHaveLength(1);
    expect(Object.keys(first[0]).sort()).toEqual(["createdAt","displayName","id","status","version"]);
    expect(first[0]).toMatchObject({displayName:"参加者",status:"active",version:1});
    const {data}=await (await consume(original)).json();
    const plHeaders={authorization:"Bearer "+data.sessionToken};
    expect((await fetch(listUrl,{headers:plHeaders})).status).toBe(403);
    expect((await fetch("/api/rooms/other/invites",{headers})).status).toBe(403);
    const pl=page("board",{sessionToken:data.sessionToken,playerId:data.identity.player.id,role:"player",inviteId:first[0].id});
    await wait(()=>expect(pl("#app").hidden).toBe(false));
    expect(pl("#invite-open").hidden).toBe(true);
    // 伏せたまま出し、目のボタンで確かめられる。
    const link=board(".bd-invite-result input"), eye=board(".bd-invite-result .login-reveal");
    expect(link.type).toBe("password");
    expect(eye.getAttribute("aria-label")).toBe("招待リンクを表示");
    eye.click();
    expect(link.type).toBe("text");
    // 再発行はアプリの確認で確かめる。やめると何も変わらない。
    board(".bd-invite-list button").click();
    expect(board(".ce-confirm").textContent).toContain("再発行しますか？");
    board(".ce-confirm button").click();
    expect(board(".ce-confirm")).toBeNull();
    expect((await list())[0].version).toBe(1);
    board(".bd-invite-list button").click();
    board(".ce-confirm .ce-danger").click();
    await wait(()=>expect(board(".bd-invite-result input")?.value).not.toBe(original));
    await ready();
    board(".bd-invite-result .ce-primary").click();
    expect(token(original)!==token(copied)).toBe(true);
    expect((await consume(original)).status).toBe(401);
    expect((await (await consume(copied)).json()).data.identity.player.id).toBe(data.identity.player.id);
    expect((await fetch("/api/invites/"+first[0].id+"/revoke",{method:"POST",headers,body:JSON.stringify({expectedVersion:1})})).status).toBe(409);
    expect((await list())[0].status).toBe("active");
    board(".bd-invite-list .ce-danger").click();
    expect(board(".ce-confirm").textContent).toContain("無効化しますか？");
    board(".ce-confirm .ce-danger").click();
    await wait(()=>expect(board(".bd-invite-list").textContent).toContain("無効 ・"));
    await ready();
    expect((await consume(copied)).status).toBe(401);
    expect((await list())[0].status).toBe("revoked");
    expect(board(".bd-invite-result input")).toBeNull();
    expect(await DB.prepare("SELECT count(*) AS n FROM players").first()).toEqual({n:2});
  });
},30000);

it("別の画面から戻っても・読み込み直しても、送り先の限定タブと書きかけと発言者を戻す（2027-01-01 閑決定、#96）",()=>withRoom(async({page,wait,edit,invitePlayer,DB})=>{
  const KEY="trpgtools.board.draft";
  const tab=board=>board("[data-tab-id]:not([data-tab-id=main])");
  const ready=board=>wait(()=>expect(board("#speaker").placeholder).not.toBe(""));
  const store=board=>board("#text").ownerDocument.defaultView.sessionStorage;
  const first=page("board");
  await wait(()=>expect(first("#send").disabled).toBe(false));
  first(".bd-chat-tab-add").click();
  edit(first("#chat-tab-name"),"相談");
  first("#chat-tab-ok").click();
  await wait(()=>expect(first("#composer-target").textContent).toBe("送り先: 相談"));
  edit(first("#speaker"),"探索者");
  edit(first("#text"),"内緒の続き");
  const saved=store(first).getItem(KEY);
  const reopen=(text=saved,actor)=>page("board",actor,false,w=>w.sessionStorage.setItem(KEY,text));

  // 元のタブが残っていれば、送り先・書きかけ・発言者がそのまま戻る。
  const back=reopen();
  await wait(()=>expect(back("#composer-target").textContent).toBe("送り先: 相談"));
  expect(back("#text").value).toBe("内緒の続き");
  expect(back("#speaker").value).toBe("探索者");
  expect(back("#send").disabled).toBe(false);
  // キャラなしで打った名前も、その書きかけと一緒に戻る。
  const named=reopen(JSON.stringify({...JSON.parse(saved),speaker:{id:null,name:"通りすがり"}}));
  await wait(()=>expect(named("#text").value).toBe("内緒の続き"));
  expect(named("#speaker").value).toBe("通りすがり");
  // ほかの人の書きかけは戻さない。
  const other=reopen(saved,await invitePlayer());
  await ready(other);
  expect(other("#text").value).toBe("");
  // 退出すると書きかけは消える。
  back("#logout").click();
  expect(store(back).getItem(KEY)).toBeNull();

  edit(named("#text"),"");
  named("#chat-tab-edit").click();
  named("#chat-tab-delete").click();
  named("#chat-tab-delete").click();
  await wait(()=>expect(tab(first)).toBeNull());
  // 開いたままの画面でも、戻ってきた画面でも、書きかけがあれば「未選択」で止める。
  const lost=reopen();
  await wait(()=>expect(lost("#composer-target").textContent).toContain("未選択"));
  for(const board of [first,lost]){
    expect(board("#composer-target").textContent).toContain("未選択");
    expect(board("#text").value).toBe("内緒の続き");
    expect(board("#send").disabled).toBe(true);
    expect(board("#roll-san").disabled).toBe(true);
    board("#composer").requestSubmit();
    expect(board("#text").value).toBe("内緒の続き");
  }
  // 未選択のまま読み込み直しても、未選択のまま。
  const again=reopen(store(lost).getItem(KEY));
  await wait(()=>expect(again("#composer-target").textContent).toContain("未選択"));
  again("[data-tab-id=main]").click();
  expect(again("#composer-target").textContent).toBe("送り先: メイン");
  expect(again("#send").disabled).toBe(false);
  expect(again("#text").value).toBe("内緒の続き");
  // 書きかけが空なら、何も知らせずにメインへ戻す。
  const empty=reopen(JSON.stringify({...JSON.parse(saved),text:""}));
  await ready(empty);
  expect(empty("#composer-target").textContent).toBe("送り先: メイン");
  expect(empty("#notice").hidden).toBe(true);
  expect(await DB.prepare("SELECT count(*) AS n FROM logs WHERE content=?").bind("内緒の続き").first("n")).toBe(0);
}),25000);

it("書きかけの発言者だったキャラが外れていたら、本人の名前で送らないよう書きかけを消す",()=>withRoom(async({page,wait,edit,hub,roomId,playerId})=>{
  const first=page("board");
  await wait(()=>expect(first("#send").disabled).toBe(false));
  edit(first("#speaker"),"探索者");
  edit(first("#text"),"キャラの台詞");
  const draft=JSON.parse(first("#text").ownerDocument.defaultView.sessionStorage.getItem("trpgtools.board.draft"));
  const back=page("board",undefined,false,w=>w.sessionStorage.setItem("trpgtools.board.draft",
    JSON.stringify({...draft,speaker:{id:"gone",name:"外れたキャラ"}})));
  await wait(()=>expect(back("#notice").textContent).toContain("本人に戻して発言欄を空にしました"));
  expect(back("#text").value).toBe("");
  expect(back("#speaker").value).toBe("");
}),15000);

it("貼り付け画面は、保存していない下書きがあるときだけアプリの確認を出して閉じる",()=>withRoom(async({page,wait,edit})=>{
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  board("#text").ownerDocument.defaultView.confirm=()=>{throw new Error("ブラウザ標準の窓は使わない");};
  edit(board("#speaker"),"探索者");
  board("#palette-open").click();
  const open=()=>{board("#palette-paste").click();return board(".bd-palette-paste");};
  const closeButton=dialog=>dialog.querySelector(".bd-dialog-actions button");
  closeButton(open()).click();
  expect(board(".ce-confirm")).toBeNull();
  expect(board(".bd-palette-paste")).toBeNull();
  const dialog=open(), [source,draft]=dialog.querySelectorAll("textarea");
  // 貼り付けのエラーは貼り付け欄のすぐ下に出す。
  edit(source,"CCB<=");
  dialog.querySelector("textarea ~ button, button").click();
  const [pasteError,draftError]=dialog.querySelectorAll("[role=alert]");
  expect(pasteError.previousElementSibling.contains(source)).toBe(true);
  expect(draftError.previousElementSibling.contains(draft)).toBe(true);
  edit(draft,"| 書きかけの行");
  closeButton(dialog).click();
  expect(board(".ce-confirm").textContent).toBe("保存していない下書きがあります。編集に戻る保存せずに閉じる");
  board(".ce-confirm button").click();
  expect(dialog.open).toBe(true);
  expect(draft.value).toBe("| 書きかけの行");
  await Promise.resolve();
  // Esc でも同じように確かめる。
  const esc=new (dialog.ownerDocument.defaultView.Event)("cancel",{cancelable:true});
  dialog.dispatchEvent(esc);
  expect(esc.defaultPrevented).toBe(true);
  board(".ce-confirm .ce-danger").click();
  await wait(()=>expect(board(".bd-palette-paste")).toBeNull());
}),15000);

it("キャラの編集を離れる・削除するときは、アプリの確認を出す",()=>withRoom(async({page,wait,edit,id,stored})=>{
  const library=page("characters");
  await wait(()=>expect(library(".sync-open")).toBeTruthy());
  const win=library("#view").ownerDocument.defaultView, back="#/c/"+id;
  const name=()=>[...library("#view").querySelectorAll("input")].find(i=>i.value.startsWith("探索者"));
  const go=()=>{win.location.hash="#/";};
  edit(name(),"探索者 改");
  go();
  await wait(()=>expect(library(".ce-confirm")).toBeTruthy());
  expect(library(".ce-confirm").textContent).toBe("保存していない変更があります。編集に戻る保存せずに移動");
  // 答えるまでは、編集中の画面とアドレスのまま。
  expect(win.location.hash).toBe(back);
  answer(library,"編集に戻る");
  await Promise.resolve();
  expect(name().value).toBe("探索者 改");
  expect(win.location.hash).toBe(back);
  const press=label=>[...library("#view").querySelectorAll("button")].find(b=>b.textContent===label).click();
  press("このキャラを削除");
  expect(library(".ce-confirm").textContent).toContain("を削除しますか？盤面に出ているこのキャラも消えます（ログは残ります）。元に戻せません。やめる削除する");
  answer(library,"やめる");
  await Promise.resolve();
  expect(await stored()).toBeTruthy();
  go();
  await wait(()=>expect(library(".ce-confirm")).toBeTruthy());
  answer(library,"保存せずに移動");
  await wait(()=>expect(win.location.hash).toBe("#/"));
  await wait(()=>expect(name()).toBeUndefined());
}),20000);

it("投入の応答待ちに検索で一覧を描き直しても二度押しできない",()=>withRoom(async({page,wait,edit,fetch,headers})=>{
  const response=await fetch("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"待機中"})});
  expect(response.status).toBe(201);
  const board=page("board");
  await wait(()=>expect(board(".bd-st-icon")).toBeTruthy());
  board("#bring-open").click();
  const go=()=>board(".bd-bring-go");
  await wait(()=>expect(go()).toBeTruthy());
  let pending;
  board.transport.intercept=message=>{
    if(message.event?.kind!=="board-character:upsert")return false;
    pending=message;
    return true;
  };
  go().click();
  await wait(()=>expect(pending).toBeTruthy());
  edit(board("#bring-search"),"待機");
  expect(go().disabled).toBe(true);
  board.transport.intercept=undefined;
  board.transport.socket.send(JSON.stringify(pending));
  await wait(()=>expect(board("#bring-list").textContent).toContain("盤面にいます"));
}),15000);

it("ネタバレ回避の他人の追加パレットは詳細で読むだけ、匿名化したら消える",()=>withRoom(async({page,wait,invitePlayer,DB,id,boardId,send})=>{
  const rows=[{name:"確認",expression:"1D6 + 2"},{name:"",expression:"<b>本文</b>  続き"}];
  await DB.prepare("UPDATE library_characters SET visibility='creator',spoiler_guard=1 WHERE id=?").bind(id).run();
  await DB.prepare("UPDATE board_characters SET library_visibility='creator',additional_palette_json=? WHERE id=?").bind(JSON.stringify(rows),boardId).run();
  const board=page("board",await invitePlayer());
  await wait(()=>expect(board(".bd-st-icon")).toBeTruthy());
  board(".bd-st-icon").click();
  const list=()=>board("#values-palette");
  expect(list().hidden).toBe(false);
  expect([...list().querySelectorAll("li")].map(li=>li.textContent)).toEqual(["確認1D6 + 2",rows[1].expression]);
  expect(list().querySelector("b,button,input,textarea")).toBeNull();
  expect(board("#values-menu").textContent).not.toContain("追加チャットパレット");
  await send("hide",{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:1,secretPresentation:"anonymous"});
  await wait(()=>expect(list().hidden).toBe(true));
  expect(list().textContent).not.toContain("本文");
}),15000);
