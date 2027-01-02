import { saveGoogleSession, SESSION_KEY } from "./session-tabs";
import { rememberApiUrl } from "./login-api";

declare const __TRPGTOOLS_API_URL__:string | undefined;
declare const __GOOGLE_CLIENT_ID__:string | undefined;
// Never send a Google credential to a URL supplied by a query, invite or local storage.
export const googleApi=typeof __TRPGTOOLS_API_URL__==="string"?__TRPGTOOLS_API_URL__.replace(/\/$/,""):"";
const client=typeof __GOOGLE_CLIENT_ID__==="string"?__GOOGLE_CLIENT_ID__:"";
export const googleEnabled=!!client && /^https:\/\/[^/?#]+$/.test(googleApi);
interface Google {
  initialize(options:{client_id:string;nonce:string;callback:(result:{credential:string})=>void}):void;
  renderButton(el:HTMLElement,options:{type:string;theme:string;text:string;locale:string;size:string}):void;
}
let loading:Promise<Google>|undefined;
function load(){
  return loading??=new Promise<Google>((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://accounts.google.com/gsi/client";
    script.referrerPolicy="origin";
    // 読み込めなかったときは覚えておかず、「つなぎ直す」でもう一度読み込めるようにする。
    const fail=()=>{loading=undefined;script.remove();reject();};
    script.onload=()=>{
      const api=(window as Window & {google?:{accounts:{id:Google}}}).google?.accounts.id;
      if(api)resolve(api);else fail();
    };
    script.onerror=fail;
    document.head.appendChild(script);
  });
}

export interface GooglePlace {
  /** ボタンを置く場所と、そのすぐ下の知らせ。 */
  target:HTMLElement;
  notice:HTMLElement;
  /** この場所がまだ使われているか。閉じた画面への返事は捨てる。 */
  current:()=>boolean;
  /** 付けると、この招待セッションの本人に連携する。なければログイン。 */
  token?:string;
  /** 部屋の招待（rm1.）。認証情報といっしょに送る。初めての人は、これで登録できる。 */
  invite?:string;
  /** 付けると、この人としてログインできたときだけ進む。ほかの人のアカウントなら、ログインせずに選び直してもらう。 */
  expected?:{playerId:string;mismatch:string};
  /** ログインか連携が済んだあと。ログインのときは、先にセッションをこのタブへ残してある。 */
  done:()=>void;
  /** まだ連携していないアカウントを選んだときの文。なければ、入室画面向けの文。 */
  notLinked?:string;
}
/**
 * Google のボタンを1つ描く。Google 側の設定はページに1つなので、2つの場所に同時には描けない。
 * 失敗したら知らせを出したままボタンを描き直すので、ページを読み込み直さずに別のアカウントを選べる。
 */
export async function renderGoogle(place:GooglePlace) {
  const {target,notice,current,token}=place;
  const route=googleApi+"/api/google/"+(token?"link":"login");
  const post=async(body:object)=>{
    const response=await fetch(route,{method:"POST",redirect:"error",credentials:"omit",
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
    return await response.json() as {ok:boolean;data?:{sessionToken?:string;identity?:{player:{id:string}};nonce?:string;linked?:boolean};error?:{code:string}};
  };
  const failure=()=>{
    if(!current())return;
    notice.textContent="Googleに接続できませんでした。";
    const retry=document.createElement("button");
    retry.type="button";retry.className="ce-small";retry.textContent="つなぎ直す";
    retry.onclick=()=>{notice.textContent="";target.replaceChildren();void renderGoogle(place);};
    target.replaceChildren(retry);
  };
  try {
    const [google,challenge]=await Promise.all([load(),post({challenge:true})]);
    if(!current())return;
    if(!challenge.data?.nonce)return failure();
    let busy=false;
    google.initialize({client_id:client,nonce:challenge.data.nonce,callback:async({credential})=>{
      if(!current()||busy)return;
      busy=true;
      notice.textContent="";
      try{
        const result=await post({credential,...(!token&&place.invite?{invite:place.invite}:{})});
        if(!current())return;
        if(token && result.data?.linked){place.done();return;}
        const player=result.data?.identity?.player.id;
        const other=!!player&&!!place.expected&&player!==place.expected.playerId;
        if(!token && !other && result.data?.sessionToken && player){
          saveGoogleSession(googleApi,result.data.sessionToken,player);
          rememberApiUrl(googleApi);
          place.done();
          return;
        }
        notice.textContent=other?place.expected!.mismatch:result.error?.code==="NOT_LINKED"?place.notLinked??"未連携のアカウントです。PLは招待で入室し、盤面でGoogleと連携してください。":
          result.error?.code==="LINK_CONFLICT"?"この組み合わせでは連携できません。連携済みのアカウントは上書きできません。":
          "Googleの確認ができませんでした。もう一度お試しください。";
        // 一度使った確認は使い回せないので、新しいボタンに替える。
        target.replaceChildren();
        void renderGoogle(place);
      }catch{failure();}
    }});
    google.renderButton(target,{type:"standard",theme:"filled_black",text:token?"continue_with":"signin_with",locale:"ja",size:"large"});
  }catch{failure();}
}

/** 3つの入室画面の、招待の下の「2回目からは」。エラーもこの中に出し、招待の欄には出さない（夏目 2027-01-01）。 */
export function googleEntry(invite:string|null) {
  if(!googleEnabled)return;
  const form=document.getElementById("login")!;
  const entry=document.getElementById("google-entry")!;
  const target=document.getElementById("google-button")!;
  const notice=document.getElementById("google-message")!;
  const enter=document.getElementById("enter") as HTMLButtonElement;
  let generation=0;
  function refresh(){
    const run=++generation;
    target.replaceChildren();
    notice.textContent="";
    if(form.hidden)return;
    entry.hidden=false;
    void renderGoogle({target,notice,current:()=>generation===run&&!form.hidden&&!enter.disabled,done:()=>location.reload()});
  }
  new MutationObserver(refresh).observe(form,{attributes:true,attributeFilter:["hidden"]});
  if(!invite&&!sessionStorage.getItem(SESSION_KEY))refresh();
}

export function googleLink(api:string,token:string,allowed:boolean) {
  document.getElementById("google-link-dialog")?.remove();
  document.getElementById("google-link")?.remove();
  if(!googleEnabled||googleApi!==api||!allowed)return;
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
    target.className="login-google-button";
    message.setAttribute("role","status");
    close.type="button";close.className="ce-small";close.textContent="閉じる";
    let linked=false;
    close.onclick=()=>dialog.close();
    dialog.onclose=()=>{dialog.remove();if(linked)button.remove();};
    dialog.replaceChildren(note,target,message,close);
    document.body.appendChild(dialog);
    dialog.showModal();
    void renderGoogle({target,notice:message,current:()=>dialog.open&&button.isConnected,token,done:()=>{
      linked=true;
      target.replaceChildren();
      message.textContent="連携しました。次からはGoogleでログインできます。";
    }});
  };
}
