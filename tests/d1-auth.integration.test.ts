import { generateKeyPair, SignJWT } from "jose";
import * as googleId from "../src/worker/google-id";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { handleAuth, type Env } from "../src/worker/auth";
import { initialApiUrl } from "../src/ui/login-api";
import worker from "../src/worker/index";
import { purgeExpiredRoom } from "../src/worker/room-lifecycle";
import { RoomHub } from "../src/worker/room-hub";
import { handleAssets } from "../src/worker/assets";

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | "]" | null = null;
  let lineComment = false;
  let blockComment = false;
  let triggerBody = false;
  let triggerBeginDepth = 0;

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    const next = sql[i + 1];

    if (lineComment) {
      if (char === "\n") { lineComment = false; current += char; }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      current += char;
      if ((quote === "]" && char === "]") || (quote !== "]" && char === quote)) {
        if (next === quote && quote !== "]") { current += next; i += 1; }
        else quote = null;
      }
      continue;
    }
    if (char === "-" && next === "-") { lineComment = true; i += 1; continue; }
    if (char === "/" && next === "*") { blockComment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; current += char; continue; }
    if (char === "[") { quote = "]"; current += char; continue; }

    current += char;
    const wordMatch = sql.slice(i).match(/^[A-Za-z_]+/);
    if (wordMatch) {
      const word = wordMatch[0].toUpperCase();
      if (!triggerBody && /\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current)) {
        triggerBody = true;
      }
      if (triggerBody && word === "BEGIN") triggerBeginDepth += 1;
      if (triggerBody && word === "END") triggerBeginDepth -= 1;
      i += wordMatch[0].length - 1;
      current += wordMatch[0].slice(1);
      continue;
    }
    if (char === ";" && (!triggerBody || triggerBeginDepth <= 0)) {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      triggerBody = false;
      triggerBeginDepth = 0;
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

describe("D1-backed authentication integration", () => {
  let miniflare: Miniflare;
  let env: Env;
  let revokeCalls: Array<{ roomId: string; playerId: string; inviteId: string; authorized: boolean }>;
  let revokeStatuses: number[];
  let failRoomHubNotifications = false;
  let closedSockets: string[];

  async function migrate(DB:D1Database,accept:(name:string)=>boolean=()=>true){
    const migrationsDirectory = resolve(process.cwd(), "migrations");
    const migrationFiles = readdirSync(migrationsDirectory)
      .filter((filename) => /^\d+.*\.sql$/.test(filename))
      .sort();
    for (const filename of migrationFiles.filter(accept)) {
      const sql = readFileSync(resolve(migrationsDirectory, filename), "utf8");
      const statements = splitSqlStatements(sql).filter(
        (statement) => !/^PRAGMA\s+foreign_keys\s*=\s*ON\s*$/i.test(statement.trim()),
      );
      for (const statement of statements) {
        await DB.prepare(statement).run();
      }
    }
  }

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "trpgtools-integration-test", OLD:"upgrade-test" },
      r2Buckets: { ASSETS: "trpgtools-assets-integration-test" },
    });

    const DB = await miniflare.getD1Database("DB");
    const ASSETS = await miniflare.getR2Bucket("ASSETS");
    await migrate(DB as unknown as D1Database);

    revokeCalls = [];
    revokeStatuses = [];
    failRoomHubNotifications = false;
    closedSockets = [];
    const ROOM_HUB = {
      idFromName: (name: string) => name,
      get: (roomId: string) => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const body = await request.clone().json().catch(() => null) as { playerId?: string; inviteId?: string } | null;
          if (body?.playerId && body.inviteId) revokeCalls.push({
            roomId,
            playerId: body.playerId,
            inviteId: body.inviteId,
            authorized: request.headers.get("x-internal-secret") === env.SESSION_SECRET,
          });
          if (failRoomHubNotifications) {
            const response = new Response("temporarily unavailable", { status: 503 });
            revokeStatuses.push(response.status);
            return response;
          }
          const socket = {
            deserializeAttachment: () => ({ v: 2, roomId, playerId: body?.playerId, role: "player", inviteId: body?.inviteId }),
            close: (_code: number, _reason: string) => { if (body?.playerId) closedSockets.push(body.playerId); },
            send: (_message: string) => undefined,
          };
          const hub = new RoomHub({
            getWebSockets: () => [socket],
            storage: {deleteAlarm:async()=>{},deleteAll:async()=>{}},
          } as unknown as DurableObjectState, { SESSION_SECRET: env.SESSION_SECRET } as never);
          const response = await hub.fetch(request);
          revokeStatuses.push(response.status);
          return response;
        },
      }),
    };

    env = {
      DB,
      ASSETS,
      APP_ORIGIN: "https://trpgtools.example.test",
      SESSION_SECRET: "integration-session-secret",
      BOOTSTRAP_SECRET: "integration-bootstrap-secret",
      ROOM_HUB,
    } as unknown as Env;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await miniflare.dispose();
  });

  async function send(path: string, options: {
    method?: string;
    token?: string;
    bootstrap?: boolean;
    body?: unknown;
  } = {}): Promise<Response> {
    const headers = new Headers();
    if (options.token) headers.set("authorization", `Bearer ${options.token}`);
    if (options.bootstrap) headers.set("x-bootstrap-secret", env.BOOTSTRAP_SECRET);
    if (options.body !== undefined) headers.set("content-type", "application/json");
    const request = new Request(`https://api.example.test${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (/\/(private-notes|dice\/history)$/.test(path)) return worker.fetch(request, env, {} as ExecutionContext);
    const response = await handleAuth(request, env);
    if (!response) throw new Error(`No auth handler for ${path}`);
    return response;
  }

  async function bootstrap(): Promise<{ token: string; playerId: string; roomId: string }> {
    const response = await send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Integration Room", displayName: "KP" },
    });
    expect(response.status).toBe(201);
    const payload = await response.json() as {
      data: { sessionToken: string; identity: { player: { id: string }; roomId: string } };
    };
    return {
      token: payload.data.sessionToken,
      playerId: payload.data.identity.player.id,
      roomId: payload.data.identity.roomId,
    };
  }

  async function issueInvite(kpToken: string, roomId: string, displayName = "PL") {
    const response = await send(`/api/rooms/${roomId}/invites`, {
      method: "POST",
      token: kpToken,
      body: { displayName, role: "player" },
    });
    expect(response.status).toBe(201);
    const payload = await response.json() as {
      data: { invite: { id: string; playerId: string }; url: string };
    };
    const token = new URLSearchParams(new URL(payload.data.url).hash.slice(1)).get("invite");
    if (!token) throw new Error("Invite URL did not contain an invite token");
    return { ...payload.data, token };
  }


  it("binds only the designated verified Gmail to the initial owner, once",async()=>{
    const kp=await bootstrap();
    const google=await setupGoogle();
    const login=(credential:string)=>google.post("login",{credential});
    const owner="owner@gmail.com";
    expect((await login(await google.token("unknown","other@gmail.com"))).status).toBe(403);
    expect((await login(await google.token("unknown",owner,undefined,{email_verified:false}))).status).toBe(403);
    expect((await login(await google.token("unknown",owner,undefined,{aud:"other"}))).status).toBe(401);
    const token=await google.token("owner-id",owner);
    expect((await google.post("login",{credential:token},undefined,"https://wrong.test")).status).toBe(403);
    const results=await Promise.all([login(token),login(token)]);
    expect(results.map(r=>r.status).sort()).toEqual([200,401]);
    expect(await results.find(r=>r.ok)!.json()).toMatchObject({data:{identity:{role:"kp",player:{id:kp.playerId},roomId:kp.roomId}}});
    expect((await login(await google.token("other-id",owner))).status).toBe(403);
    expect((await login(await google.token("owner-id","changed@gmail.com"))).status).toBe(200);
    await env.DB.prepare("UPDATE rooms SET is_archived=1").run();
    expect(await (await login(await google.token("owner-id",owner))).json()).toMatchObject({data:{identity:{roomId:null,role:null}}});
  });

  async function setupGoogle(){
    env.GOOGLE_CLIENT_ID="test-client";
    env.GOOGLE_KP_EMAIL="owner@gmail.com";
    const pair=await generateKeyPair("RS256");
    const verify=googleId.verifyGoogleId;
    vi.spyOn(googleId,"verifyGoogleId").mockImplementation((jwt,client)=>verify(jwt,client,async()=>pair.publicKey));
    const post=(action:string,body:object,session?:string,origin=env.APP_ORIGIN)=>worker.fetch(
      new Request("https://api.example.test/api/google/"+action,{method:"POST",body:JSON.stringify(body),
        headers:{Origin:origin,"Content-Type":"application/json",...(session?{Authorization:"Bearer "+session}:{})}}),env,{} as ExecutionContext);
    async function token(sub:string,email:string,session?:string,overrides:Record<string,unknown>={}){
      const challenge=await post(session?"link":"login",{challenge:true},session);
      expect(challenge.status).toBe(200);
      const {data:{nonce}}=await challenge.json() as {data:{nonce:string}};
      return new SignJWT({nonce,sub,email,email_verified:true,aud:"test-client",iss:"https://accounts.google.com",...overrides})
        .setProtectedHeader({alg:"RS256"}).setIssuedAt().setExpirationTime("3m").sign(pair.privateKey);
    }
    return {post,token};
  }

  it("links only the invited PL and keeps Google access independent from invite rotation and revocation",async()=>{
    const kp=await bootstrap();
    const google=await setupGoogle();
    const pl=await issueInvite(kp.token,kp.roomId);
    const other=await issueInvite(kp.token,kp.roomId);
    const consume=async(t:string)=>((await (await redeem(t)).json()) as {data:{sessionToken:string}}).data.sessionToken;
    const invite=await consume(pl.token),second=await consume(other.token);
    const invitedIdentity=await (await send("/api/session",{token:invite})).json();
    expect(invitedIdentity).toMatchObject({data:{canLinkGoogle:true}});
    expect(invitedIdentity).not.toHaveProperty("data.viaGoogle");
    const link=(credential:string,session=invite)=>google.post("link",{credential},session);
    const login=async()=>google.post("login",{credential:await google.token("pl","pl@gmail.com")});
    expect((await google.post("link",{challenge:true},kp.token)).status).toBe(403);
    expect((await login()).status).toBe(403);
    expect((await link(await google.token("kp","owner@gmail.com",invite))).status).toBe(409);
    const proof=await google.token("pl","pl@gmail.com",invite);
    expect((await link(proof,second)).status).toBe(401);
    expect((await google.post("login",{credential:proof})).status).toBe(401);
    expect((await link(proof)).status).toBe(200);
    expect(await (await send("/api/session",{token:invite})).json()).not.toHaveProperty("data.canLinkGoogle");
    expect((await link(await google.token("pl","pl@gmail.com",second),second)).status).toBe(409);
    expect((await link(await google.token("new","new@gmail.com",invite))).status).toBe(409);
    const {data}=await (await login()).json() as {data:{sessionToken:string;identity:{player:{id:string}}}};
    expect(data.identity.player.id).toBe(pl.invite.playerId);
    expect(await (await send("/api/session",{token:data.sessionToken})).json()).toMatchObject({data:{viaGoogle:true}});
    for(const action of ["reissue","revoke"]){
      expect((await send("/api/invites/"+pl.invite.id+"/"+action,{method:"POST",token:kp.token})).status).toBe(200);
      expect((await send("/api/session",{token:invite})).status).toBe(401);
      expect((await send("/api/session",{token:data.sessionToken})).status).toBe(200);
      expect((await login()).status).toBe(200);
    }
    expect((await send("/api/rooms/"+kp.roomId+"/socket-ticket",{method:"POST",token:data.sessionToken})).status).toBe(200);
    await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(pl.invite.playerId).run();
    expect(await (await send("/api/session",{token:data.sessionToken})).json()).toMatchObject({data:{role:"spectator"}});
    expect(await (await login()).json()).toMatchObject({data:{identity:{role:"spectator"}}});
  });

  async function recovery(token:string) {
    const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const hex = Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
    return env.DB.prepare(readFileSync("scripts/kp-recovery.sql","utf8").replace("__HASH__",hex)).first();
  }
  const redeem = (token:string,roomId?:string)=>send("/api/invites/consume",{method:"POST",body:{token,roomId}});

  async function googleOwner(){
    const kp=await bootstrap(),google=await setupGoogle();
    const login=await google.post("login",{credential:await google.token("owner","owner@gmail.com")});
    const token=(await login.json() as {data:{sessionToken:string}}).data.sessionToken;
    return {kp,google,token};
  }

  it("checks each room independently with one Google session",async()=>{
    const {kp,token}=await googleOwner();
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('other','Other',?,'now','now')").bind(kp.playerId).run();
    await env.DB.prepare("INSERT INTO room_players VALUES('other',?,'player','now')").bind(kp.playerId).run();
    for(const room of [kp.roomId,"other","unknown"]){
      for(const path of ["private-notes","dice/history","socket-ticket","invites"]){
        const method=path==="socket-ticket"?"POST":"GET";
        const response=await send("/api/rooms/"+room+"/"+path,{method,token});
        expect(response.status,path).toBe(room==="unknown"||room==="other"&&path==="invites"?403:200);
      }
    }
    expect((await send("/api/rooms/other/private-notes",{token:kp.token})).status).toBe(403);
    expect((await send("/api/session",{token})).status).toBe(200);
  });

  it("limits active rooms atomically and scopes personal login",async()=>{
    const {kp,token}=await googleOwner();
    const create=(name:string,session=token)=>send("/api/rooms",{method:"POST",token:session,body:{name}});
    expect((await create("demo",kp.token)).status).toBe(403);
    expect((await create(" ")).status).toBe(400);
    for(let i=0;i<8;i++)expect((await create(String(i))).status).toBe(201);
    const pair=await Promise.all([create("last"),create("extra")]);
    expect(pair.map(x=>x.status).sort()).toEqual([201,409]);
    const {data}=await pair.find(x=>x.ok)!.json() as {data:{id:string}};
    expect(await (await send("/api/session?roomId="+data.id,{token})).json()).toMatchObject({data:{role:"kp",roomId:data.id}});
    expect((await send("/api/rooms/unknown/enter",{token,method:"POST"})).status).toBe(404);
    const list=await (await send("/api/rooms",{token})).json() as {data:unknown[]};
    expect(list.data).toHaveLength(10);
    const path="/api/rooms/"+data.id;
    expect((await send(path,{token,method:"DELETE"})).status).toBe(200);
    expect((await create("replacement")).status).toBe(201);
    expect((await send(path+"/restore",{token,method:"POST"})).status).toBe(409);
    expect((await send("/api/rooms/"+kp.roomId+"/invites",{token,method:"POST",body:{role:"player",playerId:kp.playerId}})).status).toBe(400);
  });

  it("keeps player identity while creating an independent room",async()=>{
    const {kp,google}=await googleOwner();
    const pl=await issueInvite(kp.token,kp.roomId);
    const invite=(await (await redeem(pl.token)).json() as {data:{sessionToken:string}}).data.sessionToken;
    expect((await google.post("link",{credential:await google.token("guest","g@gmail.com",invite)},invite)).status).toBe(200);
    const token=(await (await google.post("login",{credential:await google.token("guest","g@gmail.com")})).json() as {data:{sessionToken:string}}).data.sessionToken;
    const res=await send("/api/rooms",{method:"POST",body:{name:" second "},token});
    expect(res.status).toBe(201);
    const room=(await res.json() as {data:{id:string}}).data.id;
    expect((await send("/api/session",{token:invite})).status).toBe(401);
    expect((await redeem(pl.token)).status).toBe(401);
    expect((await send("/api/invites/"+pl.invite.id+"/reissue",{token:kp.token,method:"POST"})).status).toBe(404);
    expect(await (await send("/api/session?roomId="+room,{token})).json()).toMatchObject({data:{roomName:"second",role:"kp",player:{id:pl.invite.playerId,isKp:false}}});
    expect((await send("/api/rooms/"+kp.roomId+"/invites",{token})).status).toBe(403);
    await issueInvite(token,room);
  });
  async function share(token:string,id:string){
    const path="/api/rooms/"+id+"/room-invites";
    const res=await send(path,{token,method:"POST",body:{displayName:"guest"}});
    expect(res.status).toBe(201);
    const {data}=await res.json() as {data:{url:string;id:string}};
    const invite=new URLSearchParams(new URL(data.url).hash.slice(1)).get("invite")!;
    expect(invite).toMatch(/^rm1[.]/);
    return {invite,path,key:data.id};
  }
  const join=(token:string,invite:string)=>send("/api/rooms/join",{token,method:"POST",body:{token:invite}});
  async function register(google:Awaited<ReturnType<typeof setupGoogle>>,invite:string,sub="first"){
    const response=await google.post("login",{credential:await google.token(sub,sub+"@gmail.com"),invite});
    expect(response.status).toBe(200);
    return (await response.json() as {data:{sessionToken:string;identity:{player:{id:string}}}}).data;
  }
  it("binds one Google identity per room invitation and preserves invitations on repeat entry",async()=>{
    const {kp,google,token}=await googleOwner();
    const {path,key,invite}=await share(token,kp.roomId);
    expect((await join(token,invite)).status).toBe(200);
    expect((await join(kp.token,invite)).status).toBe(403);
    const credentials=await Promise.all(["first","second"].map(sub=>google.token(sub,sub+"@gmail.com")));
    const results=await Promise.all(credentials.map(credential=>google.post("login",{credential,invite})));
    expect(results.map(r=>r.status).sort()).toEqual([200,403]);
    const guest=(await results.find(x=>x.ok)!.json() as {data:{sessionToken:string}}).data.sessionToken;
    expect((await join(guest,invite)).status).toBe(200);
    expect((await send(path,{token:guest})).status).toBe(403);
    const rotate=await send(path+"/"+key+"/reissue",{token,method:"POST",body:{expectedVersion:1}});
    expect(await rotate.json()).toMatchObject({error:{code:"INVITE_CLAIMED"}});
    const spare=await share(token,kp.roomId);
    await join(guest,spare.invite);
    const list=await (await send(path,{token})).json() as {data:{status:string}[]};
    expect(list.data.map(i=>i.status).sort()).toEqual(["active","claimed"]);
    expect(JSON.stringify(list)).not.toContain("rm1.");
    expect(await env.DB.prepare("SELECT count(*) n FROM players").first("n")).toBe(2);
  });

  it("serializes two members joining a second room and guards invitation rotation",async()=>{
    const {kp,google,token}=await googleOwner();
    const a=await register(google,(await share(token,kp.roomId)).invite);
    const b=await register(google,(await share(token,kp.roomId)).invite,"second");
    const room=(await (await send("/api/rooms",{token,method:"POST",body:{name:"new"}})).json() as {data:{id:string}}).data;
    const link=await share(token,room.id);
    const action=(what:string,version:number)=>send(link.path+"/"+link.key+"/"+what,{method:"POST",token,body:{expectedVersion:version}});
    expect((await action("revoke",1)).status).toBe(200);
    expect((await join(a.sessionToken,link.invite)).status).toBe(404);
    expect((await action("reissue",1)).status).toBe(409);
    const {data}=await (await action("reissue",2)).json() as {data:{url:string}};
    const invite=new URLSearchParams(new URL(data.url).hash.slice(1)).get("invite")!;
    const results=await Promise.all([a,b].map(x=>join(x.sessionToken,invite)));
    expect(results.map(r=>r.status).sort()).toEqual([200,404]);
    expect((await join([a,b][results.findIndex(x=>x.ok)].sessionToken,invite)).status).toBe(200);
  });
  it("upgrades a populated 0023 database without losing Google identity or the bootstrap lock",async()=>{
    const db=await miniflare.getD1Database("OLD") as unknown as D1Database;
    await migrate(db,name=>name<"0024");
    await db.batch([
      db.prepare("INSERT INTO players VALUES('p','owner',1,'now','now')"),
      db.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('r','room','p','now','now')"),
      db.prepare("INSERT INTO room_players VALUES('r','p','kp','now')"),
      db.prepare("INSERT INTO bootstrap_state VALUES(1,'p','r','now')"),
      db.prepare("INSERT INTO google_links VALUES('g','sub','p','r','kp')"),
      db.prepare("INSERT INTO socket_tickets(token_hash,room_id,player_id,role,expires_at,google_link_id) VALUES('t','r','p','kp','later','g')")
    ]);
    await migrate(db,name=>name>="0024");
    expect(await db.prepare("SELECT * FROM kp_recovery_owner").first()).toEqual({player_id:"p",room_id:"r"});
    expect(await db.prepare("SELECT * FROM google_links").first()).toEqual({id:"g",subject_hash:"sub",player_id:"p",room_id:"r",role:"kp"});
    expect(await db.prepare("SELECT * FROM socket_tickets").first()).toBeNull();
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });

  it("leaves and re-enters without losing the account, personal notes or room revision",async()=>{
    const {kp,token,google}=await googleOwner();
    const pl=await issueInvite(kp.token,kp.roomId);
    const base="/api/rooms/"+kp.roomId;
    const consume=async()=> (await (await redeem(pl.token)).json() as {data:{sessionToken:string}}).data.sessionToken;
    const session=await consume();
    const post=(op:string,t=session)=>send(base+"/"+op,{method:"POST",token:t});
    expect((await post("leave",token)).status).toBe(409);
    await env.DB.prepare("INSERT INTO room_private_notes(room_id,player_id,memo,steps_json,revision) VALUES(?,?,'test','[]',1)").bind(kp.roomId,pl.invite.playerId).run();
    const before=await env.DB.prepare("SELECT * FROM room_players ORDER BY player_id").all();
    const revision=await env.DB.prepare("SELECT revision FROM rooms").first();
    expect((await post("socket-ticket")).status).toBe(200);
    expect((await post("leave")).status).toBe(200);
    expect((await post("leave")).status).toBe(200);
    expect((await post("socket-ticket")).status).toBe(403);
    expect((await send("/api/session?roomId="+kp.roomId,{token:session})).status).toBe(403);
    expect(await (await send("/api/session",{token:session})).json()).toMatchObject({data:{roomId:null,role:null}});
    const again=await consume();
    expect(await (await send("/api/rooms",{token:again})).json()).toMatchObject({data:[{id:kp.roomId,role:"player"}]});
    expect((await google.post("link",{credential:await google.token("guest","g@gmail.com",again)},again)).status).toBe(200);
    const both=await Promise.all([post("enter",again),post("enter",again)]);
    expect(both.map(r=>r.status)).toEqual([200,200]);
    expect((await env.DB.prepare("SELECT * FROM room_players ORDER BY player_id").all()).results).toEqual(before.results);
    expect(await env.DB.prepare("SELECT revision FROM rooms").first()).toEqual(revision);
    expect(await (await send(base+"/private-notes",{token:again})).json()).toMatchObject({data:{memo:"test"}});
  });

  it("restores only before the deadline and keeps Google and the bootstrap lock after purge",async()=>{
    const {kp,google,token}=await googleOwner(),db=env.DB;
    const base="/api/rooms/"+kp.roomId;
    const guest=await register(google,(await share(token,kp.roomId)).invite);
    const remove=(t:string)=>send(base,{method:"DELETE",token:t});
    const restore=()=>send(base+"/restore",{method:"POST",token});
    expect((await remove(guest.sessionToken)).status).toBe(403);
    expect((await remove(kp.token)).status).toBe(403);
    expect((await remove(token)).status).toBe(200);
    expect(await (await send("/api/rooms/deleted",{token})).json()).toMatchObject({data:[{id:kp.roomId}]});
    expect(await (await send("/api/rooms",{token:guest.sessionToken})).json()).toMatchObject({data:[]});
    expect((await send(base+"/enter",{method:"POST",token})).status).toBe(404);
    expect((await restore()).status).toBe(200);
    expect((await send(base+"/enter",{method:"POST",token:guest.sessionToken})).status).toBe(200);
    await remove(token);
    await db.prepare("UPDATE rooms SET delete_after='2000-01-01T00:00:00.000Z'").run();
    expect((await restore()).status).toBe(404);
    await db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<5001)
      INSERT INTO dice_commands(id,room_id,actor,command_id,fingerprint,revision,state,created_at)
      SELECT n,?,'a',n,'x',1,'failed','now' FROM seq`).bind(kp.roomId).run();
    await purgeExpiredRoom(env);
    expect(await db.prepare("SELECT count(*) n FROM dice_commands").first("n")).toBe(1);
    await purgeExpiredRoom(env);
    expect(await db.prepare("SELECT count(*) n FROM rooms").first("n")).toBe(0);
    expect(await db.prepare("SELECT room_id FROM bootstrap_state").first()).toMatchObject({room_id:null});
    const login=await google.post("login",{credential:await google.token("owner","owner@gmail.com")});
    expect(await login.json()).toMatchObject({data:{identity:{roomId:null,player:{id:kp.playerId}}}});
    expect((await send("/api/bootstrap",{method:"POST",bootstrap:true,body:{roomName:"other",displayName:"owner"}})).status).toBe(409);
    expect((await send("/api/rooms",{method:"POST",token,body:{name:"again"}})).status).toBe(201);
  });

  it("closes a personal link for good when its player joins a second room",async()=>{
    const {kp,google,token}=await googleOwner();
    const pl=await issueInvite(kp.token,kp.roomId);
    const session=(await (await redeem(pl.token)).json() as {data:{sessionToken:string}}).data.sessionToken;
    expect((await google.post("link",{credential:await google.token("guest","g@gmail.com",session)},session)).status).toBe(200);
    const mine=(await (await google.post("login",{credential:await google.token("guest","g@gmail.com")})).json() as {data:{sessionToken:string}}).data.sessionToken;
    // Entering the same room again changes nothing.
    await join(mine,(await share(token,kp.roomId)).invite);
    expect((await send("/api/session",{token:session})).status).toBe(200);
    const second=(await (await send("/api/rooms",{token,method:"POST",body:{name:"second"}})).json() as {data:{id:string}}).data.id;
    expect((await join(mine,(await share(token,second)).invite)).status).toBe(200);
    const closed=async()=>{
      expect((await send("/api/session",{token:session})).status).toBe(401);
      expect((await redeem(pl.token)).status).toBe(401);
      for(const action of ["reissue","revoke"])
        expect((await send(`/api/invites/${pl.invite.id}/${action}`,{token,method:"POST",body:{roomId:kp.roomId}})).status).toBe(404);
    };
    await closed();
    await env.DB.prepare("DELETE FROM room_players WHERE room_id=? AND player_id=?").bind(second,pl.invite.playerId).run();
    await closed();
    expect((await send("/api/session?roomId="+kp.roomId,{token:mine})).status).toBe(200);
  });
  it("keeps the library editable outside a room and a link revocable after a departure",async()=>{
    const {kp,token}=await googleOwner();
    const save=(session:string,room:string)=>worker.fetch(new Request("https://api.example.test/api/characters?roomId="+room,
      {method:"POST",body:"{}",headers:{authorization:"Bearer "+session,"content-type":"application/json"}}),env,{} as ExecutionContext);
    const pl=await issueInvite(kp.token,kp.roomId);
    const session=(await (await redeem(pl.token)).json() as {data:{sessionToken:string}}).data.sessionToken;
    expect((await send(`/api/rooms/${kp.roomId}/leave`,{token:session,method:"POST"})).status).toBe(200);
    // An editor left open on the old room can still save: 422 is about the empty body.
    expect((await save(session,kp.roomId)).status).toBe(422);
    // Someone who left another room before has a link that can only be revoked.
    const away=await issueInvite(kp.token,kp.roomId);
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('other','Other',?,'now','now')").bind(kp.playerId).run();
    await env.DB.prepare("INSERT INTO room_departures(room_id,player_id,role,joined_at,left_at) VALUES('other',?,'player','now','now')").bind(away.invite.playerId).run();
    const change=(action:string)=>send(`/api/invites/${away.invite.id}/${action}`,{token,method:"POST",body:{roomId:kp.roomId}});
    expect((await change("reissue")).status).toBe(404);
    expect((await change("revoke")).status).toBe(200);
    expect((await redeem(away.token)).status).toBe(401);
  });
  it("lets a KP revoke, but not reissue, the link of someone in several rooms",async()=>{
    const {kp,token}=await googleOwner();
    const pl=await issueInvite(kp.token,kp.roomId);
    const session=(await (await redeem(pl.token)).json() as {data:{sessionToken:string}}).data.sessionToken;
    // Joined a second room without creating it, so the link was not closed.
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('other','Other',?,'now','now')").bind(kp.playerId).run();
    await env.DB.prepare("INSERT INTO room_players VALUES('other',?,'player','now')").bind(pl.invite.playerId).run();
    const change=(action:string,body:object={roomId:kp.roomId})=>send(`/api/invites/${pl.invite.id}/${action}`,{token,method:"POST",body});
    expect((await change("reissue")).status).toBe(404);
    expect((await send("/api/session",{token:session})).status).toBe(200);
    // Only a KP of a room this person is in.
    expect((await change("revoke",{roomId:"other"})).status).toBe(403);
    expect((await change("revoke",{roomId:kp.roomId,expectedVersion:9})).status).toBe(409);
    expect((await change("revoke",{roomId:kp.roomId,expectedVersion:1})).status).toBe(200);
    expect((await send("/api/session",{token:session})).status).toBe(401);
    expect((await redeem(pl.token)).status).toBe(401);
    expect((await change("reissue")).status).toBe(404);
  });

  it("lets the current room decide whether characters and images can be changed",async()=>{
    const {kp,token}=await googleOwner();
    const edit=async(room:string|null,session=token)=>{
      const query=room===null?"":"?roomId="+room;
      const call=(path:string,method:string,body?:BodyInit)=>worker.fetch(new Request("https://api.example.test"+path+query,
        {method,body,headers:{authorization:"Bearer "+session,...(typeof body==="string"?{"content-type":"application/json"}:{})}}),env,{} as ExecutionContext);
      const id=crypto.randomUUID(),form=new FormData();form.set("image","not a file");
      const [characters,assets,...writes]=(await Promise.all([call("/api/characters","GET"),call("/api/assets","GET"),
        call("/api/characters","POST","{}"),call("/api/characters/"+id,"PATCH","{}"),call("/api/characters/"+id,"DELETE"),
        call(`/api/characters/${id}/iachara-preview`,"POST","{}"),call("/api/assets","POST",form),
        call("/api/assets/"+id,"DELETE"),call(`/api/assets/${id}/references`,"DELETE")])).map(r=>r.status);
      expect([characters,assets]).toEqual([200,200]);
      // Every write must agree: all refused, or all past the permission check.
      expect(new Set(writes.map(s=>s===403)).size,String(writes)).toBe(1);
      expect(writes).not.toContain(401);
      return writes[0]!==403;
    };
    const viewOnly=async(room?:string)=>(await (await send("/api/session"+(room?"?roomId="+room:""),{token})).json() as {data:{viewOnly?:boolean}}).data.viewOnly;
    const role=(room:string,value:string)=>env.DB.prepare("UPDATE room_players SET role=? WHERE room_id=? AND player_id=?").bind(value,room,kp.playerId).run();
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('other','Other',?,'now','now')").bind(kp.playerId).run();
    await env.DB.prepare("INSERT INTO room_players VALUES('other',?,'spectator','now')").bind(kp.playerId).run();
    // KP in the room of the session, spectator in the other one.
    expect([await edit(kp.roomId),await edit("other"),await edit(null),await edit("unknown")]).toEqual([true,false,true,true]);
    expect([await viewOnly(),await viewOnly(kp.roomId),await viewOnly("other")]).toEqual([undefined,undefined,true]);
    // The other way round, with the same session.
    await role(kp.roomId,"spectator");await role("other","player");
    expect([await edit(kp.roomId),await edit("other"),await edit(null),await edit("unknown")]).toEqual([false,true,true,true]);
    expect(await viewOnly()).toBeUndefined();
    // Spectator everywhere: leaving out the room is no way around it.
    await role("other","spectator");
    expect([await edit(kp.roomId),await edit("other"),await edit(null),await edit("unknown")]).toEqual([false,false,false,false]);
    expect(await viewOnly()).toBe(true);
    // A personal link works for its own room only. Other rooms do not change that.
    await role(kp.roomId,"kp");
    const invited=await issueInvite(kp.token,kp.roomId);
    const session=(await (await send("/api/invites/consume",{method:"POST",body:{token:invited.token}})).json() as {data:{sessionToken:string}}).data.sessionToken;
    expect(await edit(null,session)).toBe(true);
    await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(invited.invite.playerId).run();
    await env.DB.prepare("INSERT INTO room_players VALUES('other',?,'player','now')").bind(invited.invite.playerId).run();
    const watching=(await (await send("/api/invites/consume",{method:"POST",body:{token:invited.token,roomId:kp.roomId}})).json() as {data:{sessionToken:string}}).data.sessionToken;
    expect([await edit(null,watching),await edit(kp.roomId,watching),await edit("other",watching)]).toEqual([false,false,false]);
  },20_000);

  it("recovers the original KP exactly once, retaining room membership and ordinary invites",async()=>{
    const kp=await bootstrap();
    const pl=await issueInvite(kp.token,kp.roomId);
    const first="kp1."+"a".repeat(43), next="kp1."+"b".repeat(43);
    expect(await recovery(first)).toBeTruthy();
    expect(await recovery(next)).toBeTruthy();
    expect((await redeem(first)).status).toBe(401);
    expect((await redeem(next,"other")).status).toBe(401);
    const attempts=await Promise.all([redeem(next),redeem(next)]);
    expect(attempts.map(r=>r.status).sort()).toEqual([200,401]);
    const success=attempts.find(r=>r.ok)!;
    expect(success.headers.get("cache-control")).toBe("no-store");
    const {data}=await success.json() as {data:{sessionToken:string}};
    expect((await redeem(next)).status).toBe(401);
    const session=await send("/api/session",{token:data.sessionToken});
    expect(await session.json()).toMatchObject({data:{role:"kp",roomId:kp.roomId,player:{id:kp.playerId}}});
    expect((await send(`/api/rooms/${kp.roomId}/socket-ticket`,{method:"POST",token:data.sessionToken})).status).toBe(200);
    expect((await redeem(pl.token)).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first()).toEqual({n:2});
  });

  it("fails closed on expiration, archive or loss of KP rights",async()=>{
    const token="kp1."+"x".repeat(43);
    expect(await recovery(token)).toBeNull();
    await bootstrap();
    await recovery(token);
    await env.DB.prepare("UPDATE kp_recovery SET expires_at=unixepoch()").run();
    expect((await redeem(token)).status).toBe(401);
    await recovery(token);
    await env.DB.prepare("UPDATE rooms SET is_archived=1").run();
    expect(await recovery(token)).toBeNull();
    expect((await redeem(token)).status).toBe(401);
    await env.DB.prepare("UPDATE rooms SET is_archived=0").run();
    await env.DB.prepare("UPDATE room_players SET role='player'").run();
    expect((await redeem(token)).status).toBe(401);
    expect(await recovery(token)).toBeNull();
  });

  it("routes health and bootstrap through the Worker entry point with CORS", async () => {
    const context = {} as ExecutionContext;
    const health = await worker.fetch(new Request("https://api.example.test/api/health", {
      headers: { Origin: env.APP_ORIGIN },
    }), env, context);
    expect(health.status).toBe(200);
    expect(health.headers.get("Access-Control-Allow-Origin")).toBe(env.APP_ORIGIN);
    expect(await health.json()).toMatchObject({ ok: true, data: { status: "ok" } });

    const bootstrapResponse = await worker.fetch(new Request("https://api.example.test/api/bootstrap", {
      method: "POST",
      headers: { Origin: env.APP_ORIGIN, "x-bootstrap-secret": env.BOOTSTRAP_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ roomName: "Worker Entry Room", displayName: "Worker KP" }),
    }), env, context);
    expect(bootstrapResponse.status).toBe(201);
    expect(bootstrapResponse.headers.get("Access-Control-Allow-Origin")).toBe(env.APP_ORIGIN);
  });

  it("persists the first KP, room, membership and bootstrap lock in D1", async () => {
    const created = await bootstrap();

    const player = await env.DB.prepare("SELECT id, display_name, is_kp FROM players WHERE id=?")
      .bind(created.playerId).first<{ id: string; display_name: string; is_kp: number }>();
    const room = await env.DB.prepare("SELECT id, name FROM rooms WHERE id=?")
      .bind(created.roomId).first<{ id: string; name: string }>();
    const membership = await env.DB.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?")
      .bind(created.roomId, created.playerId).first<{ role: string }>();
    const lock = await env.DB.prepare("SELECT player_id, room_id FROM bootstrap_state WHERE singleton=1")
      .first<{ player_id: string; room_id: string }>();

    expect(player).toMatchObject({ id: created.playerId, display_name: "KP", is_kp: 1 });
    expect(room).toMatchObject({ id: created.roomId, name: "Integration Room" });
    expect(membership?.role).toBe("kp");
    expect(lock).toMatchObject({ player_id: created.playerId, room_id: created.roomId });

    const duplicate = await send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Second Room", displayName: "Another KP" },
    });
    expect(duplicate.status).toBe(409);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM players").first<{ count: number }>())
      .toMatchObject({ count: 1 });
  });

  it("prefills the issuing API on a fresh device for new and reissued invites", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const first = new URL(invite.url);
    expect(first.origin).toBe(env.APP_ORIGIN);
    expect(first.pathname).toBe("/");
    expect(first.search).toBe("");
    expect(first.hash.startsWith("#invite=")).toBe(true);
    expect(initialApiUrl(first.search, first.hash, "", "")).toEqual({
      value: "https://api.example.test", fromLink: true,
    });
    expect(initialApiUrl("", first.hash, "", "https://api.example.test").fromLink).toBe(false);

    const response = await handleAuth(new Request(
      `https://worker.example.test:8443/api/invites/${invite.invite.id}/reissue?api=https://ignored.example`,
      { method: "POST", headers: { authorization: `Bearer ${kp.token}`, origin: env.APP_ORIGIN } },
    ), env);
    expect(response?.status).toBe(200);
    const renewed = new URL((await response!.json() as { data: { url: string } }).data.url);
    expect(renewed.origin).toBe(env.APP_ORIGIN);
    expect(renewed.search).toBe("");
    expect(renewed.hash.startsWith("#invite=")).toBe(true);
    expect(initialApiUrl("", renewed.hash, "", "")).toEqual({
      value: "https://worker.example.test:8443", fromLink: true,
    });
    const token = new URLSearchParams(renewed.hash.slice(1)).get("invite");
    expect(token).not.toBe(invite.token);
    expect((await send("/api/invites/consume", { method: "POST", body: { token } })).status).toBe(200);
  });

  it("stores only an invite token hash and consumes the invite into a D1-backed session", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);

    const stored = await env.DB.prepare("SELECT token_hash FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ token_hash: string }>();
    expect(stored?.token_hash).toBeTruthy();
    expect(stored?.token_hash).not.toBe(invite.token);

    const consumed = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(consumed.status).toBe(200);
    const payload = await consumed.json() as {
      data: { sessionToken: string; identity: { player: { id: string }; roomId: string; role: string } };
    };
    expect(payload.data.identity).toMatchObject({
      player: { id: invite.invite.playerId },
      roomId: kp.roomId,
      role: "player",
    });

    const session = await send("/api/session", { token: payload.data.sessionToken });
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      data: { player: { id: invite.invite.playerId, displayName: "PL" }, roomId: kp.roomId, role: "player" },
    });
  });


  it("allows only one concurrent first bootstrap", async () => {
    const attempt = () => send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Race Room", displayName: "Race KP" },
    });
    const responses = await Promise.all([attempt(), attempt()]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM bootstrap_state").first<{ count: number }>())
      .toMatchObject({ count: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM players").first<{ count: number }>())
      .toMatchObject({ count: 1 });
  });

  it("refreshes only rooms of the authenticated player, without sending names between hubs", async () => {
    const kp = await bootstrap();
    const otherRoomId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES(?,?,?,?,?)")
        .bind(otherRoomId, "Other Room", kp.playerId, timestamp, timestamp),
      env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,'kp',?)")
        .bind(otherRoomId, kp.playerId, timestamp),
    ]);
    const calls: string[] = [];
    env.ROOM_HUB = {
      idFromName: (name: string) => name,
      get: (room: string) => ({
        fetch: async (url: string, init: RequestInit) => {
          const request = new Request(url, init);
          if (request.headers.get("x-internal-secret") === env.SESSION_SECRET &&
              request.headers.get("x-room-id") === room && !request.body &&
              new URL(request.url).pathname === "/internal/refresh-participants") calls.push(room);
          return new Response(null, {status:204});
        },
      }),
    } as unknown as DurableObjectNamespace;
    const body = {displayName:"  新しい名前 "};
    expect((await send("/api/me", {method:"PATCH",body})).status).toBe(401);
    expect(calls).toEqual([]);
    const result = await send("/api/me", {method:"PATCH",token:kp.token,body});
    expect(await result.json()).toMatchObject({ok:true,data:{id:kp.playerId,displayName:"新しい名前"}});
    expect(calls.sort()).toEqual([kp.roomId,otherRoomId].sort());
  });

  it("rejects invite management against a different room", async () => {
    const kp = await bootstrap();
    const otherRoomId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES(?,?,?,?,?)")
        .bind(otherRoomId, "Other Room", kp.playerId, timestamp, timestamp),
      env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,'kp',?)")
        .bind(otherRoomId, kp.playerId, timestamp),
    ]);
    const response = await send(`/api/rooms/${otherRoomId}/invites`, {
      method: "POST",
      token: kp.token,
      body: { displayName: "Unauthorized PL", role: "player" },
    });
    expect(response.status).toBe(403);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM invites").first<{ count: number }>())
      .toMatchObject({ count: 0 });
  });

  it("invalidates the previous invite token when reissued", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const reissued = await send(`/api/invites/${invite.invite.id}/reissue`, {
      method: "POST",
      token: kp.token,
    });
    expect(reissued.status).toBe(200);
    const oldToken = await send("/api/invites/consume", { method: "POST", body: { token: invite.token } });
    expect(oldToken.status).toBe(401);
    const newUrl = new URL((await reissued.json() as { data: { url: string } }).data.url);
    const newToken = new URLSearchParams(newUrl.hash.slice(1)).get("invite");
    expect(newToken).toBeTruthy();
    const newInvite = await send("/api/invites/consume", { method: "POST", body: { token: newToken } });
    expect(newInvite.status).toBe(200);
  });

  it("rejects an expired invite", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    await env.DB.prepare("UPDATE invites SET expires_at=? WHERE id=?")
      .bind(new Date(Date.now() - 60_000).toISOString(), invite.invite.id).run();
    const response = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(response.status).toBe(401);
  });

  it("keeps invite revocation successful when RoomHub notification returns non-2xx", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    failRoomHubNotifications = true;

    const revoked = await send(`/api/invites/${invite.invite.id}/revoke`, {
      method: "POST",
      token: kp.token,
    });

    expect(revoked.status).toBe(200);
    expect(revokeStatuses).toEqual([503]);
    const stored = await env.DB.prepare("SELECT revoked_at FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ revoked_at: string | null }>();
    expect(stored?.revoked_at).toBeTruthy();
  });

  it("rejects an invite and its already-issued session after revocation", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const consumed = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    const consumedPayload = await consumed.json() as { data: { sessionToken: string } };

    const revoked = await send(`/api/invites/${invite.invite.id}/revoke`, {
      method: "POST",
      token: kp.token,
    });
    expect(revoked.status).toBe(200);
    expect(revokeCalls).toContainEqual({ roomId: kp.roomId, playerId: invite.invite.playerId, inviteId: invite.invite.id, authorized: true });
    expect(revokeStatuses).toEqual([204]);
    expect(closedSockets).toContain(invite.invite.playerId);

    const oldSession = await send("/api/session", { token: consumedPayload.data.sessionToken });
    expect(oldSession.status).toBe(401);

    const reusedInvite = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(reusedInvite.status).toBe(401);
    expect(await env.DB.prepare("SELECT revoked_at, version FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ revoked_at: string | null; version: number }>())
      .toMatchObject({ version: 2 });
  });

  it("stores an authenticated PNG in the player-scoped R2 library and serves it privately", async () => {
    const kp = await bootstrap();
    const png = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
    const form = new FormData();
    form.set("image", new File([png], "portrait.png", { type: "image/png" }));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(upload?.status).toBe(201);
    const payload = await upload!.json() as { data: { id: string; sizeBytes: number; optimized: boolean } };
    expect(payload.data).toMatchObject({ sizeBytes: png.length, optimized: false });

    const listed = await handleAssets(new Request("https://api.example.test/api/assets", {
      headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(await listed!.json()).toMatchObject({ data: [ { id: payload.data.id, filename: "portrait.png" } ] });

    const content = await handleAssets(new Request(`https://api.example.test/api/assets/${payload.data.id}/content`, {
      headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(content?.status).toBe(200);
    expect(content?.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await content!.arrayBuffer())).toEqual(png);
  });

  it("rejects oversized non-PNG images and unsupported image signatures", async () => {
    const kp = await bootstrap();
    const oversized = new Uint8Array(10_000_000 + 1);
    oversized.set([0xff,0xd8,0xff]);
    const form = new FormData();
    form.set("image", new File([oversized], "large.jpg", { type: "image/jpeg" }));
    const tooLarge = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(tooLarge?.status).toBe(413);
    expect(await tooLarge!.json()).toMatchObject({ error: { code: "IMAGE_TOO_LARGE" } });

    const invalid = new FormData();
    invalid.set("image", new File([new Uint8Array([1,2,3])], "fake.png", { type: "image/png" }));
    const unsupported = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: invalid,
    }), env);
    expect(unsupported?.status).toBe(415);
  });

  it("updates a character portrait only with an asset owned by the authenticated player", async () => {
    const kp = await bootstrap();
    const timestamp = new Date().toISOString();
    const characterId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,created_at,updated_at) VALUES(?,?,?,?, 'everyone',?,?)"
    ).bind(characterId, kp.playerId, kp.playerId, "Portrait API Test", timestamp, timestamp).run();

    const form = new FormData();
    form.set("image", new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1])], "owned.png"));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    const assetId = ((await upload!.json()) as { data: { id: string } }).data.id;

    const context = {} as ExecutionContext;
    const patch = await worker.fetch(new Request(`https://api.example.test/api/characters/${characterId}`, {
      method: "PATCH", headers: { authorization: `Bearer ${kp.token}`, "content-type": "application/json" },
      body: JSON.stringify({ revision: 1, patch: { data: { portraitAssetId: assetId } } }),
    }), env, context);
    expect(patch.status).toBe(200);
    expect(await patch.json()).toMatchObject({ ok: true, data: { id: characterId, data: { portraitAssetId: assetId }, revision: 2 } });
    expect(await env.DB.prepare("SELECT asset_id FROM asset_references WHERE target_type='library_character' AND target_id=?")
      .bind(characterId).first()).toMatchObject({ asset_id: assetId });

    const invite = await issueInvite(kp.token, kp.roomId);
    const consumed = await worker.fetch(new Request("https://api.example.test/api/invites/consume", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: invite.token }),
    }), env, context);
    const session = ((await consumed.json()) as { data: { sessionToken: string } }).data.sessionToken;
    const forbiddenAsset = await worker.fetch(new Request(`https://api.example.test/api/characters/${characterId}`, {
      method: "PATCH", headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
      body: JSON.stringify({ revision: 2, patch: { data: { portraitAssetId: crypto.randomUUID() } } }),
    }), env, context);
    expect(forbiddenAsset.status).toBe(404);
    expect(await forbiddenAsset.json()).toMatchObject({ error: { code: "ASSET_NOT_FOUND" } });
  });

  it("prevents deletion while an image is referenced and permits deletion after unlinking", async () => {
    const kp = await bootstrap();
    const timestamp = new Date().toISOString();
    const characterId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES(?,?,?,?,?,?)"
    ).bind(characterId, kp.playerId, kp.playerId, "Asset Test", timestamp, timestamp).run();

    const form = new FormData();
    form.set("image", new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1])], "portrait.png"));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    const assetId = ((await upload!.json()) as { data: { id: string } }).data.id;

    await env.DB.prepare("UPDATE library_characters SET data_json=? WHERE id=?")
      .bind(JSON.stringify({ portraitAssetId: assetId }), characterId).run();
    const blocked = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}`, {
      method: "DELETE", headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(blocked?.status).toBe(409);
    await env.DB.prepare("UPDATE library_characters SET data_json='{}' WHERE id=?").bind(characterId).run();
    const deleted = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}`, {
      method: "DELETE", headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(deleted?.status).toBe(200);
  });

  it("enforces the per-player 1 GB image library quota", async () => {
    const kp = await bootstrap();
    const seededAt = new Date().toISOString();
    await env.DB.batch(Array.from({ length: 100 }, (_, index) => env.DB.prepare(
      "INSERT INTO player_assets(id,owner_player_id,object_key,filename,content_type,size_bytes,original_size_bytes,optimized,created_at) VALUES(?,?,?,?,?,?,?,?,?)"
    ).bind(crypto.randomUUID(), kp.playerId, `players/${kp.playerId}/assets/quota-seed-${index}`, "quota-seed.png", "image/png", 10_000_000, 10_000_000, 0, seededAt)));

    const png = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
    const form = new FormData();
    form.set("image", new File([png], "over-quota.png"));
    const response = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(response?.status).toBe(413);
    expect(await response!.json()).toMatchObject({ error: { code: "PLAYER_QUOTA_EXCEEDED" } });
  });

  it("rejects uploads with excessive image dimensions", async () => {
    const kp = await bootstrap();
    const oversizedDimensions = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0x20,0x01,0,0,0,1]);
    const form = new FormData();
    form.set("image", new File([oversizedDimensions], "too-wide.png"));
    const response = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(response?.status).toBe(422);
    expect(await response!.json()).toMatchObject({ error: { code: "IMAGE_DIMENSIONS_INVALID" } });
  });

  it("rejects a declared oversized request before multipart parsing", async () => {
    const kp = await bootstrap();
    const response = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST",
      headers: { authorization: `Bearer ${kp.token}`, "content-type": "multipart/form-data; boundary=x", "content-length": "999999999" },
      body: "--x--",
    }), env);
    expect(response?.status).toBe(413);
    expect(await response!.json()).toMatchObject({ error: { code: "UPLOAD_TOO_LARGE" } });
  });

  it("rejects oversized PNGs at the Worker because optimization must happen in the browser", async () => {
    const kp = await bootstrap();
    const oversized = new Uint8Array(10_000_001);
    oversized.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    oversized.set([0,0,0,1,0,0,0,1], 16);
    const form = new FormData();
    form.set("image", new File([oversized], "large.png", { type: "image/png" }));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(upload?.status).toBe(413);
    expect(await upload!.json()).toMatchObject({ error: { code: "IMAGE_TOO_LARGE" } });
  });


  it("applies board portrait visibility for creator name-and-portrait, anonymous, and removed characters", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const consumed = await send("/api/invites/consume", { method: "POST", body: { token: invite.token } });
    const sessionToken = ((await consumed.json()) as { data: { sessionToken: string } }).data.sessionToken;

    const createAsset = async (filename: string) => {
      const form = new FormData();
      form.set("image", new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1])], filename));
      const response = await handleAssets(new Request("https://api.example.test/api/assets", {
        method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
      }), env);
      expect(response?.status).toBe(201);
      return ((await response!.json()) as { data: { id: string } }).data.id;
    };
    const createBoardCharacter = async (assetId: string, secret: "name-and-portrait" | "anonymous", removed: number) => {
      const timestamp = new Date().toISOString();
      const libraryId = crypto.randomUUID();
      const boardId = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,created_at,updated_at) VALUES(?,?,?,?, 'creator',?,?)"
      ).bind(libraryId, kp.playerId, kp.playerId, "Secret Portrait", timestamp, timestamp).run();
      await env.DB.prepare(
        "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,secret_presentation,library_visibility,creator_player_id,library_revision,created_at,updated_at,is_removed) VALUES(?,?,?,?,?,?,?,'creator',?,1,?,?,?)"
      ).bind(boardId, kp.roomId, libraryId, "Secret Portrait", "{}", assetId, secret, kp.playerId, timestamp, timestamp, removed).run();
      return boardId;
    };

    const visibleId = await createAsset("visible.png");
    const anonymousId = await createAsset("anonymous.png");
    const removedId = await createAsset("removed.png");
    await createBoardCharacter(visibleId, "name-and-portrait", 0);
    await createBoardCharacter(anonymousId, "anonymous", 0);
    await createBoardCharacter(removedId, "name-and-portrait", 1);

    const getContent = (assetId: string) => handleAssets(new Request(`https://api.example.test/api/assets/${assetId}/content`, {
      headers: { authorization: `Bearer ${sessionToken}` },
    }), env);
    expect((await getContent(visibleId))?.status).toBe(200);
    expect((await getContent(anonymousId))?.status).toBe(404);
    expect((await getContent(removedId))?.status).toBe(404);
  });

});
