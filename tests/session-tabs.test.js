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
it("3画面と盤面からのキャラ詳細は同一タブ。マニュアルは別タブ",()=>{
  for(const name of ["board","images","characters"]){
    const w=new JSDOM(readFileSync(`src/ui/${name}/${name}.html`,"utf8")).window;
    const links=w.document.querySelectorAll('a[href="board.html"],a[href="images.html"],a[href="characters.html"],#values-detail');
    expect(links.length).toBe(name==="board"?3:2);
    for(const link of links)expect(link.target).toBe("");
    if(name==="board")expect(w.document.querySelector(".bd-dice-manual a").target).toBe("_blank");
    w.close();
  }
});
it("Google退出前は他のタブの未保存編集を警告し、キャンセルで退出しない",()=>{
  const google=tab(null,"me","a"), invite=tab(null,"other","b",false);
  try {
    google.w.confirm=vi.fn(()=>false);
    expect(google.tabs.confirmLogout()).toBe(false);
    expect(google.w.confirm).toHaveBeenCalledWith(expect.stringContaining("他のタブの未保存の編集は失われます"));
    expect(google.w.localStorage.length).toBe(0);
    expect(google.exit).not.toHaveBeenCalled();
    google.w.confirm.mockReturnValue(true);
    expect(google.tabs.confirmLogout(true)).toBe(true);
    expect(google.w.confirm).toHaveBeenLastCalledWith(expect.stringContaining("この画面と他のタブ"));
    invite.w.confirm=vi.fn(()=>false);
    expect(invite.tabs.confirmLogout()).toBe(true);
    expect(invite.w.confirm).not.toHaveBeenCalled();
    expect(invite.tabs.confirmLogout(true)).toBe(false);
    expect(invite.w.confirm).toHaveBeenCalledWith("保存していない変更があります。破棄して退出しますか？");
  } finally {
    google.w.close();
    invite.w.close();
  }
});
