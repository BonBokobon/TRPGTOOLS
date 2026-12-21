import { isRecord } from "./room-protocol";
import type {RoomRole} from "../shared/models";

const fields=["backgroundAssetId","foregroundAssetId","mapAssetId"] as const;
type Scene={name:string}&Record<typeof fields[number],string|null>;
const assetId=(v:unknown):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=100;

export function readScene(raw:unknown,validated:boolean):Scene {
  const scene:Scene={name:"",backgroundAssetId:null,foregroundAssetId:null,mapAssetId:null};
  if(!isRecord(raw))return scene;
  if(typeof raw.name==="string"&&Array.from(raw.name.trim()).length<=100)scene.name=raw.name.trim();
  if(validated)for(const k of fields)if(assetId(raw[k]))scene[k]=raw[k];
  return scene;
}

export async function saveScene(db:D1Database, actor:{roomId:string;playerId:string;role:RoomRole},
  revision:number, before:Scene, input:Record<string,unknown>, timestamp:string){
  const {roomId,playerId,role}=actor;
  const invalid=()=>{throw new Error("ROOMHUB:INVALID_SCENE");};
  if(!Object.keys(input).length||Object.keys(input).some(k=>!["name",...fields].includes(k)))return invalid();
  const patch:Partial<Scene>={};
  if("name" in input){
    if(typeof input.name!=="string"||Array.from(input.name.trim()).length>100)return invalid();
    patch.name=input.name.trim();
  }
  const required=new Set<string>();
  for(const k of fields){
    if(!(k in input))continue;
    const id=input[k];
    if(id!==null&&!assetId(id))return invalid();
    if(id!==null)required.add(id);
    patch[k]=id;
  }
  const next={...before,...patch};
  const ids=[...required];
  const guard=ids.length?`AND (SELECT COUNT(*) FROM player_assets WHERE owner_player_id=? AND id IN (${ids.map(()=>"?").join(",")}))=?`:"";
  const params=ids.length?[playerId,...ids,ids.length]:[];
  const where=`id=? AND revision=? AND EXISTS(SELECT 1 FROM room_players WHERE room_id=rooms.id
    AND player_id=? AND role=? AND role IN ('kp','player')) ${guard}`;
  const args=[roomId,revision,playerId,role,...params];
  if(JSON.stringify(before)===JSON.stringify(next)){
    if(!await db.prepare("SELECT id FROM rooms WHERE "+where).bind(...args).first())return invalid();
    return null;
  }
  const historyId=crypto.randomUUID();
  const results=await db.batch([
    db.prepare("UPDATE rooms SET scene_json=?,scene_validated=1,revision=revision+1,updated_at=? WHERE "+where+" RETURNING revision")
      .bind(JSON.stringify(next),timestamp,...args),
    db.prepare(`INSERT INTO room_action_history(id,room_id,actor_player_id,target_type,target_id,action,before_json,after_json,created_at,previous_mutation_id)
      SELECT ?,id,?,'scene',id,'update',?,?,?,(SELECT last_mutation_id FROM board_character_mutation_state
        WHERE room_id=rooms.id AND target_type='scene' AND target_id=rooms.id)
      FROM rooms WHERE id=? AND revision=? AND updated_at=?`)
      .bind(historyId,playerId,JSON.stringify(before),JSON.stringify(next),timestamp,roomId,revision+1,timestamp),
    db.prepare(`INSERT INTO board_character_mutation_state(room_id,target_type,target_id,last_mutation_id)
      SELECT room_id,'scene',target_id,id FROM room_action_history WHERE id=?
      ON CONFLICT(room_id,target_type,target_id) DO UPDATE SET last_mutation_id=excluded.last_mutation_id`).bind(historyId),
    db.prepare(`DELETE FROM room_action_history WHERE room_id=? AND actor_player_id=?
      AND EXISTS(SELECT 1 FROM room_action_history WHERE id=?) AND id NOT IN
      (SELECT id FROM room_action_history WHERE room_id=? AND actor_player_id=? ORDER BY created_at DESC,id DESC LIMIT 5)`)
      .bind(roomId,playerId,historyId,roomId,playerId)
  ]);
  if(!results[0].results?.length){
    const current=await db.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    if(current?.revision!==revision)throw new Error("ROOMHUB:REVISION_CONFLICT");
    return invalid();
  }
  return patch;
}
