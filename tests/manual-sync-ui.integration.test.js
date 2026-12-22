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
it("盤面とキャラ庫でSANを往復し、未保存の入力・未反映バッジ・D1の値を確認する", async()=>{
  const mf = new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"sync-ui"}});
  const pages = [], peers = new Set(), errors = [];
  try {
    const DB = await mf.getD1Database("DB");
    await applyMigrations(DB);
    const base = "https://app.example.test";
    const env = { DB, APP_ORIGIN:base, SESSION_SECRET:"sync-ui-session", BOOTSTRAP_SECRET:"sync-ui-bootstrap" };
    const fetch = (url,init)=>worker.fetch(new Request(new URL(url,base),init),env,{});
    const boot = await fetch("/api/bootstrap",{method:"POST",headers:{"x-bootstrap-secret":env.BOOTSTRAP_SECRET,"content-type":"application/json"},
      body:JSON.stringify({roomName:"卓",displayName:"KP"})});
    const {data:{sessionToken,identity:{roomId,player:{id:playerId}}}} = await boot.json();
    const headers = {authorization:"Bearer "+sessionToken,"content-type":"application/json"};
    const created = await fetch("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"探索者"})});
    const {data:{id,revision:initial}} = await created.json();
    const seeded = await fetch("/api/characters/"+id,{method:"PATCH",headers,
      body:JSON.stringify({revision:initial,patch:{data:{derived:{san:{current:60}}}}})});
    expect(seeded.status).toBe(200);
    const {data:{revision}} = await seeded.json();
    const hub = new RoomHub({getWebSockets:()=>[...peers],storage:{get:async()=>undefined,put:async()=>{}}},env);
    env.ROOM_HUB = {idFromName:x=>x,get:()=>({fetch:(url,init)=>hub.fetch(new Request(url,init))})};
    const peer = {deserializeAttachment:()=>({v:2,roomId,playerId,role:"kp",inviteId:null}),send(){}};
    const boardId = crypto.randomUUID();
    await hub.webSocketMessage(peer,JSON.stringify({type:"room:command",commandId:"bring",expectedRevision:0,event:{
      kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:id,revision,displayNameOverride:null,secretPresentation:"name-and-portrait"}
    }}));
    class LocalSocket {
      static OPEN=1;
      readyState=1;
      constructor(){
        this.peer = {...peer,send:data=>this.onmessage?.({data})};
        peers.add(this.peer);
        this.snapshot().catch(e=>errors.push(e));
      }
      async snapshot(){
        const room = await hub.getRoom(roomId);
        const state = await hub.snapshot(room,playerId,"kp");
        this.peer.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state}));
      }
      send(data){hub.webSocketMessage(this.peer,data).catch(e=>errors.push(e));}
      close(){peers.delete(this.peer);}
    }
    function page(name){
      const path = "src/ui/"+name+"/"+name;
      const dom = new JSDOM(readFileSync(path+".html","utf8"),{url:base+"/"+name+".html"+(name==="characters"?"#/c/"+id:""),
        runScripts:"outside-only",pretendToBeVisual:true});
      const w = dom.window;
      pages.push(w);
      Object.assign(w,{fetch,WebSocket:LocalSocket,structuredClone,scrollTo:()=>{},TextEncoder,TextDecoder});
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.sessionStorage.setItem("trpgtools.images.session",JSON.stringify({api:base,session:sessionToken}));
      const bundle = buildSync({entryPoints:[path+".ts"],bundle:true,write:false,outdir:"dist",format:"iife",
        loader:{".css":"empty",".webp":"dataurl",".mp3":"dataurl",".svg":"dataurl",".png":"dataurl"}});
      w.eval(bundle.outputFiles[0].text);
      return selector=>w.document.querySelector(selector);
    }
    const wait = fn=>vi.waitFor(()=>{if(errors.length) throw errors[0]; fn();},{timeout:5000,interval:25});
    function edit(input,value){
      input.value=String(value);
      input.dispatchEvent(new input.ownerDocument.defaultView.Event("input",{bubbles:true}));
    }
    const board=page("board"), library=page("characters");
    const san='input[aria-label="SANの現在値"]';
    const stored=async()=>{
      const row=await DB.prepare("SELECT b.snapshot_json,c.data_json FROM board_characters b JOIN library_characters c ON c.id=b.library_character_id WHERE b.id=?").bind(boardId).first();
      return [row.snapshot_json,row.data_json].map(json=>JSON.parse(json).derived.san.current);
    };
    await wait(()=>{expect(board(".bd-st-icon")).toBeTruthy();expect(library(".sync-open")).toBeTruthy();});
    board(".bd-st-icon").click();
    expect(await stored()).toEqual([60,60]);
    edit(board('[data-focus-key="san:current"]'),47);
    expect(board(".sync-open").disabled).toBe(true);
    board("#values-ok").click();
    await wait(()=>{expect(board(".bd-st-icon .sync-badge")).toBeTruthy();expect(library(".sync-badge")).toBeTruthy();});
    expect(await stored()).toEqual([47,60]);
    board(".bd-st-icon").click();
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
    // A change from the other window invalidates an open preview but not an unsaved edit.
    edit(library(san),49);
    board(".bd-st-icon").click();
    edit(board('[data-focus-key="san:current"]'),45);
    board("#values-ok").click();
    await wait(()=>{expect(library(".sync-badge")).toBeTruthy();expect(board(".bd-st-icon .sync-badge")).toBeTruthy();});
    expect(library(san).value).toBe("49");
    board(".bd-st-icon").click();
    board(".sync-open").click();
    await wait(()=>expect(board(".sync-actions button")?.disabled).toBe(false));
    const stale = board(".sync-actions button");
    library(".ce-head-actions button").click();
    await wait(()=>{expect(board(".sync-dialog")).toBeNull();expect(library(".sync-badge")?.textContent).toContain("両側");});
    stale.click();
    expect(await stored()).toEqual([45,49]);
    board("#values-close").click();
    board(".bd-st-icon").click();
    const status = board("#values-status");
    status.value = "missing";
    status.dispatchEvent(new status.ownerDocument.defaultView.Event("change"));
    board("#values-ok").click();
    await wait(()=>expect(board(".bd-st-icon").title).toContain("傷跡"));
    board(".bd-st-icon").click();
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
    expect(board(".bd-st-icon .sync-badge").title).toBe("状態・傷跡・狂気");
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
    expect(errors).toEqual([]);
  } finally {
    for (const w of pages) w.close();
    await mf.dispose();
  }
},30000);
