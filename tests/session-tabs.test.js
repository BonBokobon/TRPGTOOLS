import { JSDOM } from "jsdom";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

const source=buildSync({entryPoints:["src/ui/session-tabs.ts"],write:false,bundle:true,format:"iife",globalName:"sessions"}).outputFiles[0].text;
const api="https://api.example.test";
function tab(storage,id,token,google=true){
  const w=new JSDOM("",{runScripts:"outside-only",url:"https://app.example.test"}).window;
  if(storage) Object.defineProperty(w,"localStorage",{value:storage});
  w.sessions=w.eval(source+"\nsessions");
  const exit=vi.fn(()=>{tabs.clear();w.sessionStorage.clear();});
  const tabs=w.sessions.sessionTabs(exit);
  const identity={player:{id},viaGoogle:google};
  if(google)w.sessions.saveGoogleSession(api,token,id);
  else w.sessionStorage.setItem(w.sessions.SESSION_KEY,JSON.stringify({api,session:token}));
  expect(tabs.enter(api,token,identity)).toBe(true);
  return {w,exit,tabs,identity};
}
it("Google退出は同じブラウザ・同じ本人に限り、招待タブには及ばない",()=>{
  const a=tab(null,"me","credential1"), storage=a.w.localStorage;
  const same=tab(storage,"me","credential2"), other=tab(storage,"other","credential3"), invite=tab(storage,"me","credential4",false);
  a.tabs.logout();
  expect(storage.length).toBe(1);
  expect(JSON.stringify(storage)).not.toContain("credential");
  for(const {w} of [same,other,invite])w.dispatchEvent(new w.StorageEvent("storage",{key:storage.key(0)}));
  expect(same.exit).toHaveBeenCalledOnce();
  expect(other.exit).not.toHaveBeenCalled();
  expect(invite.exit).not.toHaveBeenCalled();
  for(const t of [a,same,other,invite])t.w.close();
});
it("休止中・画面遷移中のタブでも以前のログインを復元しない。退出後の再ログインは可能",()=>{
  const a=tab(null,"me","a"),storage=a.w.localStorage;
  const paused=tab(storage,"me","b"), moving=tab(storage,"me","c");
  moving.tabs.clear();
  a.tabs.logout();
  paused.w.dispatchEvent(new paused.w.Event("pageshow"));
  expect(paused.exit).toHaveBeenCalledOnce();
  expect(moving.tabs.enter(api,"c",moving.identity)).toBe(false);
  expect(moving.exit).toHaveBeenCalledOnce();
  const next=tab(storage,"me","new");
  expect(next.exit).not.toHaveBeenCalled();
  for(const t of [a,paused,moving,next])t.w.close();
});
it("4画面と盤面からのキャラ詳細は同一タブ。マニュアルは別タブ",()=>{
  for(const name of ["board","images","characters","rooms"]){
    const w=new JSDOM(readFileSync(`src/ui/${name}/${name}.html`,"utf8")).window;
    const links=w.document.querySelectorAll('a[href="board.html"],a[href="images.html"],a[href="characters.html"],a[href="rooms.html"],#values-detail');
    expect(links.length).toBe(name==="characters"?3:name==="rooms"?2:4);
    for(const link of links)expect(link.target).toBe("");
    if(name==="board")expect(w.document.querySelector(".bd-dice-manual a").target).toBe("_blank");
    w.close();
  }
});
it("退出の確認はアプリのダイアログで出し、やめるでは退出しない",async()=>{
  const google=tab(null,"me","a"), invite=tab(null,"other","b",false);
  const answer=async(t,dirty,ok)=>{
    const asked=t.tabs.confirmLogout(dirty);
    const dialog=t.w.document.querySelector(".ce-confirm");
    const text=dialog.textContent;
    dialog.querySelector(ok?".ce-danger":"button").click();
    expect(t.w.document.querySelector(".ce-confirm")).toBeNull();
    return {text,leave:await asked};
  };
  try {
    for(const {w} of [google,invite]){
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
      w.confirm=()=>{throw new Error("ブラウザ標準の窓は使わない");};
    }
    const stay=await answer(google,false,false);
    expect(stay.leave).toBe(false);
    expect(stay.text).toContain("他のタブもログアウトし、未保存の編集は消えます");
    expect(google.w.localStorage.length).toBe(0);
    expect(google.exit).not.toHaveBeenCalled();
    const leave=await answer(google,true,true);
    expect(leave.leave).toBe(true);
    expect(leave.text).toContain("この画面と他のタブ");
    expect(invite.tabs.confirmLogout()).toBe(true);
    const edit=await answer(invite,true,false);
    expect(edit.leave).toBe(false);
    expect(edit.text).toContain("編集に戻る");
    expect(edit.text).toContain("保存せずにログアウト");
  } finally {
    google.w.close();
    invite.w.close();
  }
});
