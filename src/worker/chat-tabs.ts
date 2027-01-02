import { MAX_CHAT_TABS, tabNameProblem, type ChatTab, type Participant } from "../shared/chat-tabs";
import type { RoomRole } from "../shared/models";
import type { TabCommand } from "./room-protocol";

type Actor = { playerId:string; role:RoomRole };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface ChatScope { chatTabs: ChatTab[]; participants: Participant[]; members: Participant[]; departed: Set<string> }

export async function chatScope(db:D1Database, room:string):Promise<ChatScope> {
  const [people,tabs] = await db.batch([
    db.prepare(`SELECT p.id,p.display_name AS displayName,m.role,m.here FROM (
      SELECT player_id,role,joined_at,1 AS here FROM room_players WHERE room_id=?1
      UNION ALL SELECT player_id,role,joined_at,0 FROM room_departures WHERE room_id=?1
    ) m JOIN players p ON p.id=m.player_id ORDER BY m.joined_at,p.id`).bind(room),
    db.prepare("SELECT id,name,creator,viewers FROM chat_tabs WHERE room_id=? AND deleted=0 ORDER BY rowid").bind(room),
  ]);
  const entries=people.results as unknown as (Participant & {here:number})[];
  const departed=new Set(entries.filter(p=>!p.here).map(p=>p.id));
  const participants=entries.map(({here,...person})=>person);
  const members=participants.filter(p=>!departed.has(p.id));
  const eligible = new Set(participants.filter(p=>p.role!=="spectator").map(p=>p.id));
  const chatTabs = (tabs.results as {id:string;name:string;creator:string;viewers:string}[]).map(row=>({
    id:String(row.id), name:String(row.name), createdByPlayerId:String(row.creator),
    viewerPlayerIds:(JSON.parse(String(row.viewers)) as string[]).filter(id=>eligible.has(id)),
  }));
  return {chatTabs,participants,members,departed};
}

export function tabAccess(scope:ChatScope, id:unknown, actor:Actor) {
  if (actor.role==="spectator" || !scope.members.some(p=>p.id===actor.playerId && p.role===actor.role)) return false;
  return scope.chatTabs.some(t=>t.id===id && t.viewerPlayerIds.includes(actor.playerId));
}

function reject(code:string):never { throw new Error("ROOMHUB:"+code); }

// All tab mutations and log/dice commands share the same RoomHub queue.
export async function changeTab(db:D1Database, room:string, actor:Actor, event:TabCommand) {
  const scope = await chatScope(db,room);
  const {chatTabs,participants} = scope;
  if (!scope.members.some(p=>p.id===actor.playerId && p.role===actor.role && p.role!=="spectator")) reject("FORBIDDEN");
  const id = event.kind==="chat-tab:delete" ? event.tabId : event.tab.id;
  if (!uuid.test(id)) reject("INVALID_CHAT_TAB");
  const prior = chatTabs.find(t=>t.id===id);
  if (event.kind!=="chat-tab:create" && prior?.createdByPlayerId!==actor.playerId) reject("FORBIDDEN");
  let write:D1PreparedStatement;
  const cleanup:D1PreparedStatement[]=[];
  if (event.kind==="chat-tab:delete") {
    write=db.prepare("UPDATE chat_tabs SET deleted=1,name='',creator='',viewers='[]' WHERE room_id=? AND id=? AND creator=? AND deleted=0")
      .bind(room,id,actor.playerId);
    cleanup.push(
      db.prepare("DELETE FROM logs WHERE room_id=? AND chat_tab_id=?").bind(room,id),
      db.prepare(`INSERT INTO retired_dice_keys(room_id,actor,command_id,fingerprint,revision,result)
        SELECT room_id,actor,command_id,fingerprint,revision,
          CASE WHEN state IN ('changed','noop','skipped') THEN state ELSE 'processed' END
        FROM dice_commands WHERE room_id=? AND chat_tab_id=?`).bind(room,id),
      db.prepare("DELETE FROM dice_commands WHERE room_id=? AND chat_tab_id=?").bind(room,id),
    );
  } else {
    const name=event.tab.name.trim();
    if (tabNameProblem(name,chatTabs,prior?.id) || /[\u0000-\u001f\u007f]/.test(name)) reject("INVALID_CHAT_TAB");
    const ids=[...new Set([actor.playerId,...event.tab.viewerPlayerIds])];
    const allowed=new Set(participants.filter(p=>p.role!=="spectator").map(p=>p.id));
    if (ids.some(player=>!allowed.has(player))) reject("INVALID_CHAT_TAB");
    if (event.kind==="chat-tab:create") {
      if (chatTabs.length>=MAX_CHAT_TABS) reject("CHAT_TAB_LIMIT");
      if (await db.prepare("SELECT 1 FROM chat_tabs WHERE room_id=? AND id=?").bind(room,id).first()) reject("INVALID_CHAT_TAB");
      write=db.prepare("INSERT INTO chat_tabs(room_id,id,name,creator,viewers) VALUES(?,?,?,?,?)")
        .bind(room,id,name,actor.playerId,JSON.stringify(ids));
    } else {
      write=db.prepare("UPDATE chat_tabs SET name=?,viewers=? WHERE room_id=? AND id=? AND creator=? AND deleted=0")
        .bind(name,JSON.stringify(ids),room,id,actor.playerId);
    }
  }
  await db.batch([write,...cleanup,db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?")
    .bind(new Date().toISOString(),room)]);
  return new Set([...(prior?.viewerPlayerIds??[]),actor.playerId,
    ...(event.kind==="chat-tab:delete"?[]:event.tab.viewerPlayerIds)]);
}
