import { authenticate, type Env } from "./auth";
import { IacharaParseError, parseIacharaRenderedHtml } from "./iachara-parser";

interface BrowserRunBinding {
  quickAction(action: "content", options: Record<string, unknown>): Promise<Response>;
}
type PreviewEnv = Env & { BROWSER?: BrowserRunBinding };
const fail=(status:number,code:string,message:string)=>Response.json({ok:false,error:{code,message}},{status});
const ok=<T>(data:T)=>Response.json({ok:true,data});
const allowedUrl=(value:unknown):URL|null=>{
  if(typeof value!=="string"||value.length>500)return null;
  try{
    const url=new URL(value);
    if(url.protocol!=="https:"||url.hostname!=="iachara.com"||url.port||url.username||url.password)return null;
    if(!/^\/view\/\d+\/?$/.test(url.pathname))return null;
    url.search="";url.hash="";
    return url;
  }catch{return null;}
};
const allowedFinal=(value:unknown):boolean=>{
  if(typeof value!=="string")return false;
  try{const url=new URL(value);return url.protocol==="https:"&&url.hostname==="iachara.com"&&!url.port&&!url.username&&!url.password;}
  catch{return false;}
};

/** POST /api/characters/:id/iachara-preview — one explicit, stateless preview request. */
export async function handleIacharaPreview(request:Request,env:PreviewEnv):Promise<Response|null>{
  const match=new URL(request.url).pathname.match(/^\/api\/characters\/([^/]+)\/iachara-preview$/);
  if(!match)return null;
  if(request.method!=="POST")return fail(405,"METHOD_NOT_ALLOWED","Use POST for an iAchara preview.");
  const auth=await authenticate(request,env);
  if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
  if(auth.claims.role==="spectator")return fail(403,"FORBIDDEN","Spectators cannot import characters.");
  let characterId:string;
  try{characterId=decodeURIComponent(match[1]);}catch{return fail(400,"INVALID_INPUT","Character ID encoding is invalid.");}
  if(!/^[0-9a-f-]{36}$/i.test(characterId))return fail(400,"INVALID_INPUT","Character ID is invalid.");
  const existing=await env.DB.prepare("SELECT owner_player_id,creator_player_id FROM library_characters WHERE id=?").bind(characterId)
    .first<{owner_player_id:string;creator_player_id:string}>();
  if(!existing)return fail(404,"CHARACTER_NOT_FOUND","Character not found.");
  if(existing.owner_player_id!==auth.player.id&&existing.creator_player_id!==auth.player.id)
    return fail(403,"FORBIDDEN","Only the owner or creator can import into this character.");

  const body=await request.json().catch(()=>null) as {url?:unknown;includePortrait?:unknown}|null;
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>k!=="url"&&k!=="includePortrait"))
    return fail(400,"INVALID_INPUT","A JSON object with url and optional includePortrait is required.");
  if(body.includePortrait!==undefined&&typeof body.includePortrait!=="boolean")
    return fail(400,"INVALID_INPUT","includePortrait must be a boolean.");
  if(body.includePortrait===true)
    return fail(422,"PORTRAIT_IMPORT_UNAVAILABLE","Portrait import is not available in this preview build. No image was fetched.");
  const target=allowedUrl(body.url);
  if(!target)return fail(422,"INVALID_ICHARA_URL","Use an HTTPS iachara.com/view/<id> URL.");
  if(!env.BROWSER)return fail(503,"BROWSER_UNAVAILABLE","Browser preview is not configured.");

  try{
    // Requests are constrained to the approved host. No cookies, credentials, custom headers,
    // retries, queueing, or persisted browser output are used.
    const response=await env.BROWSER.quickAction("content",{
      url:target.toString(),
      allowRequestPattern:["^https://iachara\\.com/"],
      rejectRequestPattern:["^(?!https://iachara\\.com/)"],
      gotoOptions:{waitUntil:"networkidle2",timeout:30000},
      waitForTimeout:20000,
      actionTimeout:55000,
      cacheTtl:0
    });
    if(!response.ok)return fail(502,"ICHARA_FETCH_FAILED","The character sheet could not be loaded.");
    const payload=await response.json().catch(()=>null) as {success?:boolean;result?:unknown;meta?:{finalUrl?:unknown;redirectChain?:unknown[]}}|null;
    if(!payload?.success||typeof payload.result!=="string")
      return fail(502,"ICHARA_FETCH_FAILED","The character sheet could not be loaded.");
    if(payload.meta?.finalUrl!==undefined&&!allowedFinal(payload.meta.finalUrl))
      return fail(422,"ICHARA_REDIRECT_REJECTED","The page redirected outside the approved host.");
    if(Array.isArray(payload.meta?.redirectChain)&&payload.meta!.redirectChain!.some(item=>!allowedFinal(item)))
      return fail(422,"ICHARA_REDIRECT_REJECTED","The page redirected outside the approved host.");
    if(payload.result.length>4_000_000)
      return fail(422,"ICHARA_PAGE_TOO_LARGE","The character sheet is too large to preview.");
    const sheet=parseIacharaRenderedHtml(payload.result);
    return ok(sheet);
  }catch(error){
    if(error instanceof IacharaParseError)
      return fail(422,"ICHARA_PARSE_FAILED","The character sheet structure could not be read. No data was changed.");
    return fail(502,"ICHARA_FETCH_FAILED","The character sheet could not be loaded. No data was changed.");
  }
}
