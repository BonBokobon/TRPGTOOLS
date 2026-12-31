import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

const base="https://api.example.test";
function page(name,link=false){
  const path="src/ui/"+name+"/"+name;
  const dom=new JSDOM(readFileSync(path+".html","utf8"),{runScripts:"outside-only",url:"https://app.example.test/?api=https://other.example.test"});
  const w=dom.window;
  const api={initialize:vi.fn(),renderButton:vi.fn()};
  const fetch=vi.fn(async(url,init)=>{
    const data=JSON.parse(init.body).challenge?{nonce:"test-nonce"}:link?{linked:true}:undefined;
    return Response.json(data?{ok:true,data}:{ok:false,error:{code:"NOT_LINKED"}});
  });
  Object.assign(w,{fetch,google:{accounts:{id:api}},AbortController,structuredClone,TextEncoder,TextDecoder,scrollTo(){}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
  const entry=link?{stdin:{contents:'export {googleLink} from "./src/ui/google";',resolveDir:process.cwd()}}:
    {entryPoints:[name==="images"?"src/ui/images/main.ts":path+".ts"]};
  const script=buildSync({...entry,write:false,bundle:true,outdir:"dist",format:"iife",globalName:"testUI",
    define:{__TRPGTOOLS_API_URL__:JSON.stringify(base),__GOOGLE_CLIENT_ID__:'"test-client"'},
    loader:{".css":"empty",".webp":"dataurl",".mp3":"dataurl",".svg":"dataurl",".png":"dataurl"}});
  w.eval(script.outputFiles[0].text);
  return {w,api,fetch};
}
it.each(["board","characters","images"])("%s uses only the configured Google login endpoint and retains invite entry",async name=>{
  const {w,api,fetch}=page(name);
  try{
    w.document.querySelector("script[src='https://accounts.google.com/gsi/client']").onload();
    await vi.waitFor(()=>expect(api.renderButton).toHaveBeenCalledOnce());
    const config=api.initialize.mock.calls[0][0];
    expect(config.nonce).toBe("test-nonce");
    await config.callback({credential:"test-id"});
    expect(fetch.mock.calls.map(c=>c[0])).toEqual(Array(2).fill(base+"/api/google/login"));
    expect(w.document.querySelector("#message").textContent).toContain("未連携");
    expect(w.document.querySelector("#enter").disabled).toBe(false);
    expect(w.sessionStorage.getItem("trpgtools.images.session")).toBeNull();
  }finally{w.close();}
});
it("offers linking on the trusted board for eligible players and confirms success",async()=>{
  const {w,api,fetch}=page("board",true);
  try{
    const button=()=>w.document.querySelector("#google-link");
    w.testUI.googleLink(base,"invite-session",false);
    expect(button()).toBeNull();
    w.testUI.googleLink("https://other.example.test","invite-session",true);
    expect(button()).toBeNull();
    w.testUI.googleLink(base,"invite-session",true);
    button().click();
    w.document.querySelector("script[src='https://accounts.google.com/gsi/client']").onload();
    await vi.waitFor(()=>expect(api.renderButton).toHaveBeenCalledOnce());
    await api.initialize.mock.calls[0][0].callback({credential:"test-id"});
    expect(fetch.mock.calls[1][0]).toBe(base+"/api/google/link");
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer invite-session");
    expect(w.document.querySelector("dialog[open]").textContent).toContain("連携しました");
    w.document.querySelector("dialog[open] button").click();
    expect(button()).toBeNull();
  }finally{w.close();}
});
