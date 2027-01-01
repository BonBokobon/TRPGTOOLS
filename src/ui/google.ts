import { saveGoogleSession } from "./session-tabs";
import { rememberApiUrl } from "./login-api";

declare const __TRPGTOOLS_API_URL__:string | undefined;
declare const __GOOGLE_CLIENT_ID__:string | undefined;
// Never send a Google credential to a URL supplied by a query, invite or local storage.
const base=typeof __TRPGTOOLS_API_URL__==="string"?__TRPGTOOLS_API_URL__.replace(/\/$/,""):"";
const client=typeof __GOOGLE_CLIENT_ID__==="string"?__GOOGLE_CLIENT_ID__:"";
const enabled=!!client && /^https:\/\/[^/?#]+$/.test(base);
interface Google {
  initialize(options:{client_id:string;nonce:string;callback:(result:{credential:string})=>void}):void;
  renderButton(el:HTMLElement,options:{type:string;text:string;locale:string;size:string}):void;
}
let loading:Promise<Google>|undefined;
function load(){
  return loading??=new Promise<Google>((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://accounts.google.com/gsi/client";
    script.referrerPolicy="origin";
    script.onload=()=>{
      const api=(window as Window & {google?:{accounts:{id:Google}}}).google?.accounts.id;
      if(api)resolve(api);else reject();
    };
    script.onerror=()=>reject();
    document.head.appendChild(script);
  });
}

async function render(target:HTMLElement,notice:HTMLElement,current:()=>boolean,token?:string,onLinked?:()=>void) {
  const route=base+"/api/google/"+(token?"link":"login");
  const post=async(body:object)=>{
    const response=await fetch(route,{method:"POST",redirect:"error",credentials:"omit",
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
    return await response.json() as {ok:boolean;data?:{sessionToken?:string;identity?:{player:{id:string}};nonce?:string;linked?:boolean};error?:{code:string}};
  };
  const failure=()=>{if(current())notice.textContent="Googleに接続できませんでした。再読み込みしてお試しください。";};
  try {
    const [google,challenge]=await Promise.all([load(),post({challenge:true})]);
    if(!current())return;
    if(!challenge.data?.nonce)return failure();
    let busy=false;
    google.initialize({client_id:client,nonce:challenge.data.nonce,callback:async({credential})=>{
      if(!current()||busy)return;
      busy=true;
      try{
        const result=await post({credential});
        if(!current())return;
        if(token && result.data?.linked){
          onLinked?.();
          target.replaceChildren();
          notice.textContent="連携しました。次からはGoogleでログインできます。";
          return;
        }
        if(!token && result.data?.sessionToken && result.data.identity?.player.id){
          saveGoogleSession(base,result.data.sessionToken,result.data.identity.player.id);
          rememberApiUrl(base);
          location.reload();
          return;
        }
        target.replaceChildren();
        notice.textContent=result.error?.code==="NOT_LINKED"?"未連携のアカウントです。PLは招待で入室し、盤面でGoogleと連携してください。別のアカウントで試すには再読み込みしてください。":
          result.error?.code==="LINK_CONFLICT"?"この組み合わせでは連携できません。連携済みのアカウントは上書きできません。":
          "Googleの確認ができませんでした。再読み込みしてお試しください。";
      }catch{target.replaceChildren();failure();}
    }});
    google.renderButton(target,{type:"standard",text:token?"continue_with":"signin_with",locale:"ja",size:"large"});
  }catch{failure();}
}

export function googleEntry(invite:string|null) {
  if(!enabled)return;
  const form=document.getElementById("login")!;
  const target=document.createElement("div");
  const message=document.getElementById("message")!;
  const enter=document.getElementById("enter") as HTMLButtonElement;
  form.insertBefore(target,form.querySelector('label[for="token"]'));
  let generation=0;
  function refresh(){
    const run=++generation;
    target.replaceChildren();
    if(form.hidden)return;
    void render(target,message,()=>generation===run&&!form.hidden&&!enter.disabled);
  }
  new MutationObserver(refresh).observe(form,{attributes:true,attributeFilter:["hidden"]});
  if(!invite&&!sessionStorage.getItem("trpgtools.images.session"))refresh();
}

export function googleLink(api:string,token:string,allowed:boolean) {
  document.getElementById("google-link-dialog")?.remove();
  document.getElementById("google-link")?.remove();
  if(!enabled||base!==api||!allowed)return;
  const button=document.createElement("button");
  button.type="button";button.id="google-link";button.className="ce-small";
  button.textContent="Googleと連携";
  const logout=document.getElementById("logout")!;
  logout.parentNode!.insertBefore(button,logout);
  button.onclick=()=>{
    const dialog=document.createElement("dialog");
    dialog.id="google-link-dialog";
    dialog.setAttribute("aria-label","Googleと連携");
    dialog.className="bd-dice-dialog";
    const note=document.createElement("p");
    note.textContent="自分のGoogleアカウントを選んでください。招待リンクが無効になっても、Googleから入室できます。連携後はここでアカウントを変更できません。";
    const target=document.createElement("div"),message=document.createElement("p"),close=document.createElement("button");
    message.setAttribute("role","status");
    close.type="button";close.className="ce-small";close.textContent="閉じる";
    let linked=false;
    close.onclick=()=>dialog.close();
    dialog.onclose=()=>{dialog.remove();if(linked)button.remove();};
    dialog.replaceChildren(note,target,message,close);
    document.body.appendChild(dialog);
    dialog.showModal();
    void render(target,message,()=>dialog.open&&button.isConnected,token,()=>{linked=true;});
  };
}
