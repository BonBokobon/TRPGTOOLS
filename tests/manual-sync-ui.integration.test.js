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
    expect(board(".sync-content").querySelectorAll("input:checked")).toHaveLength(4);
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
    await wait(()=>expect(library(".sync-badge")?.title).toContain("傷跡"));
    board(".bd-st-icon").click();
    await wait(()=>expect(board("#values-menu .sync-badge")?.title).toContain("傷跡"));
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-content strong")?.textContent).toBe("両側で変更"));
    board('.sync-content input[value="status"]').click();
    board(".sync-directions button:last-child").click();
    await wait(()=>expect(board(".sync-content").textContent).toContain("SAN4549"));
    expect(board('.sync-content input[value="status"]').checked).toBe(false);
    board(".sync-actions button").click();
    await wait(()=>expect(board('.bd-bar[aria-label^="SAN 49"]')).toBeTruthy());
    expect(await stored()).toEqual([49,49]);
    await wait(()=>expect(library(".sync-badge")?.title).toBe("状態・傷跡・狂気"));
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
  await wait(()=>expect(library(".sync-content input")).toBeTruthy());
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
    expect(board("#order-reset-icon").hidden).toBe(false);
    board("#order-reset-icon").click();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    const dex = state.boardCharacters[boardId].snapshot.abilities.dex;
    dex.base = 10;
    dex.temporaryChanges = [{id:"boost",label:"加速",amount:10}];
    update();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    board("#order-reset-icon").click();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    dex.temporaryChanges = [];
    update();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    board("#order-reset-icon").click();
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
    expect(board("#order-reset-icon").hidden).toBe(false);
    state.boardCharacters.third = {...fast,id:"third",name:"追加"};
    update();
    expect(JSON.parse(storage.getItem(key))).toEqual([boardId,fast.id,"third"]);
    expect(board("#characters li:last-child .bd-name").textContent).toBe("追加");
    delete state.boardCharacters.third;
    update();
    expect(JSON.parse(storage.getItem(key))).toEqual([boardId,fast.id]);
    board("#order-reset-icon").click();
    expect(storage.getItem(key)).toBeNull();
    expect(board("#characters .bd-name").textContent).toBe("俊足");
    board("#order-open").click();
    expect(board("#order-list small").textContent).toBe("DEX 17");
    expect(board("#order-description").textContent).not.toContain("この端末で");
    const speaker = board("#speaker").innerHTML;
    const portraits = board("#portraits").innerHTML;
    const down = board("#order-list li:first-child button:last-child");
    down.focus();
    down.click();
    expect(board("#characters .bd-name").textContent).toBe("探索者");
    expect(board("#order-list li:last-child button").ownerDocument.activeElement).toBe(board("#order-list li:last-child button"));
    expect(board("#speaker").innerHTML).toBe(speaker);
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
    expect(board("#order-reset-icon").hidden).toBe(true);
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
    expect(second("#speaker").textContent).toContain("PL（キャラなし）");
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
    expect(second("#speaker").textContent).toContain("夏目（キャラなし）");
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
  const choose=id=>{
    board("#speaker").value=id;
    board("#speaker").dispatchEvent(new win.Event("change"));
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
  choose("");
  expect(board("#roll-san").hidden).toBe(true);
  choose(boardId);
  board("#palette-open").click();
  board(".bd-star").click();
  expect(win.localStorage.getItem(key)).toBeNull();
},{skills:[{id:crypto.randomUUID(),key:null,name:"見張り",specialty:null,category:"exploration",isCustom:true,
  baseValue:25,baseValueAdjustment:-5,occupationPoints:15,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false}]}),15000);

it("盤面SANを0・負数・1000へ変えると即振りと開いたパレットが一緒に切り替わる",()=>withRoom(async({page,wait,send,boardId})=>{
  const board=page("board");
  await wait(()=>expect(board("#send").disabled).toBe(false));
  const speaker=board("#speaker");
  const win=speaker.ownerDocument.defaultView;
  win.localStorage.setItem("trpgtools.board.diceSound","off");
  speaker.value=boardId;
  speaker.dispatchEvent(new win.Event("change"));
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

it("キャラの発言権を失ったら本人に戻して下書きと選択を消し、再公開でも復元しない",()=>withRoom(async({page,wait,invitePlayer,boardId,send,edit})=>{
  const pl=page("board",await invitePlayer());
  const select=pl("#speaker");
  const win=select.ownerDocument.defaultView;
  await wait(()=>expect(select.options.length).toBe(2));
  select.value=boardId;
  select.dispatchEvent(new win.Event("change"));
  pl("#palette-open").click();
  expect(pl("#roll-san").hidden).toBe(false);
  expect(pl(".bd-palette-line")).toBeTruthy();
  const key=Object.keys(win.localStorage).find(k=>k.startsWith("trpgtools.board.speaker."));
  expect(win.localStorage.getItem(key)).toBe(boardId);
  edit(pl("#palette-search"),"正気度");
  edit(pl("#text"),"S1D100 書きかけ");
  const present=(secretPresentation,expectedBoardRevision)=>send("speaker-"+expectedBoardRevision,{
    kind:"board-character:set-presentation",boardCharacterId:boardId,secretPresentation,expectedBoardRevision
  });
  await present("anonymous",1);
  await wait(()=>expect(select.options.length).toBe(1));
  expect(select.value).toBe("");
  expect(pl("#roll-san").hidden).toBe(true);
  expect(pl(".bd-palette-line")).toBeNull();
  expect(pl("#text").value).toBe("");
  expect(pl("#palette-search").value).toBe("");
  expect(win.localStorage.getItem(key)).toBeNull();
  expect(pl("#speaker-icon").textContent).toBe("P");
  await present("name-and-portrait",2);
  await wait(()=>expect(select.options.length).toBe(2));
  expect(select.value).toBe("");
  expect(pl("#text").value).toBe("");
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
  await wait(()=>expect(first("#speaker").options.length).toBe(2));
  expect(first("#speaker").value).toBe("");
  const win=first("#speaker").ownerDocument.defaultView;
  first("#speaker").value=boardId;
  first("#speaker").dispatchEvent(new win.Event("change"));
  expect(win.localStorage.getItem(key)).toBe(boardId);
  edit(first("#text"),"退出前の下書き");
  first("#logout").click();
  expect(first("#speaker").options.length).toBe(0);
  expect(first("#text").value).toBe("");
  const restore=w=>w.localStorage.setItem(key,win.localStorage.getItem(key));
  const board=page("board",undefined,false,restore),other=page("board",actor,false,restore);
  await wait(()=>{
    expect(board("#speaker").value).toBe(boardId);
    expect(other("#speaker").options.length).toBe(2);
  });
  expect(other("#speaker").value).toBe("");
  expect(board("#roll-san").hidden).toBe(false);
  const select=board("#speaker"), w=select.ownerDocument.defaultView;
  edit(board("#text"),"手動の切替では保持");
  select.value="";
  select.dispatchEvent(new w.Event("change"));
  expect(w.localStorage.getItem(key)).toBeNull();
  w.localStorage.setItem(key,boardId);
  await board.transport.socket.snapshot();
  expect(select.value).toBe("");
  expect(board("#text").value).toBe("手動の切替では保持");
  select.value=boardId;
  select.dispatchEvent(new w.Event("change"));
  w.localStorage.setItem(key,"other-tab");
  const room=await hub.getRoom(roomId);
  const state=await hub.snapshot(room,playerId,"kp");
  board.transport.socket.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:{...state,boardCharacters:{}}}));
  expect(w.localStorage.getItem(key)).toBe("other-tab");
  expect(board("#text").value).toBe("");
  await board.transport.socket.snapshot();
  expect(select.value).toBe("");
}),15000);

it("端末保存が使えなくても発言者を選んで再接続できる",()=>withRoom(async({page,wait,boardId})=>{
  const board=page("board",undefined,false,w=>{
    Object.defineProperty(w,"localStorage",{get(){throw new w.DOMException("unavailable","SecurityError");}});
  });
  const select=board("#speaker");
  await wait(()=>expect(select.options.length).toBe(2));
  select.value=boardId;
  select.dispatchEvent(new select.ownerDocument.defaultView.Event("change"));
  expect(board("#roll-san").hidden).toBe(false);
  await board.transport.socket.snapshot();
  expect(select.value).toBe(boardId);
}),15000);
