import { handleAuth, type Env } from "./auth";

function cors(response:Response,request:Request,env:Env):Response{
 const origin=request.headers.get("Origin"),headers=new Headers(response.headers);
 if(origin&&origin===env.APP_ORIGIN){
  headers.set("Access-Control-Allow-Origin",origin);headers.set("Vary","Origin");
  headers.set("Access-Control-Allow-Methods","GET,POST,PATCH,DELETE,OPTIONS");
  headers.set("Access-Control-Allow-Headers","Authorization,Content-Type,x-bootstrap-secret");
  headers.set("Access-Control-Max-Age","86400");
 }
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
export default {
 async fetch(request:Request,env:Env):Promise<Response>{
  const origin=request.headers.get("Origin");
  if(request.method==="OPTIONS"){
   if(!origin||origin!==env.APP_ORIGIN)return new Response(null,{status:403});
   return cors(new Response(null,{status:204}),request,env);
  }
  const authResponse=await handleAuth(request,env);
  if(authResponse)return cors(authResponse,request,env);
  const url=new URL(request.url);
  if(url.pathname==="/api/health")return cors(Response.json({ok:true,data:{status:"ok"}}),request,env);
  return cors(Response.json({ok:false,error:{code:"NOT_FOUND",message:"Not found."}},{status:404}),request,env);
 }
};
