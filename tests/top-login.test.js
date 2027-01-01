import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import { expect, it, vi } from "vitest";

const base="https://api.example.test", site="https://app.example.test/";
/** TOPページ（index.html）に、ビルドと同じ top.ts を読み込む。移動先は jsdom が知らせる「未実装」から拾う。 */
function top({client="test-client",session={canLinkGoogle:true},consume,hash=""}={}){
  const moves=[], virtualConsole=new VirtualConsole();
  virtualConsole.on("jsdomError",e=>{ if(/navigation/.test(e.message)) moves.push("moved"); });
  const html=readFileSync("index.html","utf8").replace(/<script(?! type="module")[\s\S]*?<\/script>/g,"");
  const dom=new JSDOM(html,{runScripts:"outside-only",url:site+hash,virtualConsole});
  const w=dom.window, google={initialize:vi.fn(),renderButton:vi.fn()}, results=[];
  const identity={player:{id:"p1",displayName:"参加者"},roomId:"r1",role:"player"};
  const fetch=vi.fn(async(url,init={})=>{
    const ok=data=>Response.json({ok:true,data});
    if(url.endsWith("/api/invites/consume")) return consume?consume(JSON.parse(init.body)):ok({sessionToken:"invite-session",identity});
    if(url.endsWith("/api/session")) return ok({...identity,...session});
    return JSON.parse(init.body).challenge?ok({nonce:"n"}):results.shift()();
  });
  Object.assign(w,{fetch,AbortController,google:{accounts:{id:google}}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
  const bundle=buildSync({entryPoints:["src/ui/top.ts"],write:false,bundle:true,format:"iife",
    define:{__TRPGTOOLS_API_URL__:JSON.stringify(base),__GOOGLE_CLIENT_ID__:JSON.stringify(client)}});
  w.eval(bundle.outputFiles[0].text);
  const $=s=>w.document.querySelector(s);
  return {w,$,google,fetch,results,moves,
    gsi:()=>$("script[src='https://accounts.google.com/gsi/client']")?.onload(),
    drawn:n=>vi.waitFor(()=>expect(google.renderButton).toHaveBeenCalledTimes(n)),
    pick:()=>google.initialize.mock.calls.at(-1)[0].callback({credential:"id"}),
    paste:text=>{ $("#tp-invite").value=text; $(".tp-first").dispatchEvent(new w.Event("submit",{cancelable:true})); },
    saved:()=>JSON.parse(w.sessionStorage.getItem("trpgtools.images.session"))};
}
const login=ok=>()=>Response.json(ok?{ok:true,data:{sessionToken:"google-session",identity:{player:{id:"p1"}}}}:{ok:false,error:{code:"NOT_LINKED"}});

it("Googleの設定がないビルドではLoginを出さない",()=>{
  const t=top({client:""});
  expect(t.$("#top-login").hidden).toBe(true);
  t.w.close();
});
it("連携が済んだ人は、Googleを選ぶだけで盤面に入る。未連携なら招待の欄へ案内し、選び直せる",async()=>{
  const t=top();
  try{
    expect(t.$("#top-login").hidden).toBe(false);
    t.$("#top-login").click();
    t.gsi();
    await t.drawn(1);
    t.results.push(login(false),login(true));
    await t.pick();
    expect(t.$(".tp-dialog").textContent).toContain("初めての人は、下に招待リンクを貼ってください。");
    expect(t.saved()).toBeNull();
    await t.drawn(2);
    await t.pick();
    expect(t.saved()).toMatchObject({api:base,session:"google-session"});
    expect(t.moves).toHaveLength(1);
  }finally{t.w.close();}
});
it("初めての人は、招待リンクを貼ってGoogleを選ぶと、連携して盤面に入る",async()=>{
  const t=top();
  try{
    t.$("#top-login").click();
    t.gsi();
    await t.drawn(1);
    expect(t.$("#tp-invite").type).toBe("password");
    expect(t.$(".login-reveal").getAttribute("aria-label")).toBe("入力した内容を表示");
    t.paste(site+"#invite=abc&api="+encodeURIComponent(base));
    await t.drawn(2);
    expect(JSON.parse(t.fetch.mock.calls.find(c=>c[0].endsWith("/consume"))[1].body)).toEqual({token:"abc"});
    // 連携が済むまでは、このタブにログインを残さない。
    expect(t.saved()).toBeNull();
    expect(t.$(".tp-first").hidden).toBe(true);
    expect(t.$(".tp-dialog").textContent).toContain("参加者 さんとして連携します。");
    t.results.push(()=>Response.json({ok:true,data:{linked:true}}));
    await t.pick();
    const call=t.fetch.mock.calls.at(-1);
    expect(call[0]).toBe(base+"/api/google/link");
    expect(call[1].headers.Authorization).toBe("Bearer invite-session");
    expect(t.saved()).toEqual({api:base,session:"invite-session"});
    expect(t.moves).toHaveLength(1);
  }finally{t.w.close();}
});
it("無効な招待・違う接続先・連携済みの招待は、その場で知らせて盤面へ進まない",async()=>{
  const cases=[
    [{consume:()=>Response.json({ok:false,error:{code:"INVITE_INVALID"}},{status:401})},"abc","このリンクは無効か期限切れです。発行した人に再発行を頼んでください。"],
    [{},site+"#invite=abc&api=https%3A%2F%2Fother.example.test","接続先が違うようです。KPに招待リンクを確認してください。"],
    [{session:{}},"abc","この招待はもう連携が済んでいます。"],
    [{consume:()=>Response.json({ok:false,error:{code:"ROOM_REQUIRED"}},{status:409})},"abc","参加している部屋が複数あります。盤面の入室画面で部屋を指定"],
  ];
  for(const [options,text,message] of cases){
    const t=top(options);
    t.$("#top-login").click();
    t.paste(text);
    await vi.waitFor(()=>expect(t.$(".tp-first .tp-error").textContent).toContain(message));
    expect(t.saved()).toBeNull();
    expect(t.moves).toHaveLength(0);
    t.w.close();
  }
});
it("KPの再入室用リンクは使い切りなので、そのまま盤面に入る",async()=>{
  const t=top({consume:()=>Response.json({ok:true,data:{sessionToken:"kp-session",identity:{player:{id:"k"},roomId:"r1",role:"kp"}}})});
  t.$("#top-login").click();
  t.paste("kp1.abc");
  await vi.waitFor(()=>expect(t.saved()).toEqual({api:base,session:"kp-session"}));
  expect(t.moves).toHaveLength(1);
  t.w.close();
});
