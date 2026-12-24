import { it,expect } from "vitest";
import { Miniflare } from "miniflare";
import { applyMigrations } from "./helpers/migrations";

it("upgrades existing portrait references, visibility history and its mutation pointer intact",async()=>{
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"scene-migration"}});
  try{
    const db=await mf.getD1Database("DB") as unknown as D1Database;
    await applyMigrations(db,name=>name.slice(0,4)<"0013");
    await db.batch([
      db.prepare("INSERT INTO players(id,display_name,created_at,updated_at) VALUES('u','KP','t','t')"),
      db.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('r','A','u','t','t')"),
      db.prepare("INSERT INTO player_assets VALUES('img','u','key','f','image/png',1,1,0,'t')"),
      db.prepare("INSERT INTO asset_references VALUES('img','u','library_character','lc','t')"),
      db.prepare("INSERT INTO asset_references VALUES('img','u','board_character','bc','t')"),
      db.prepare("INSERT INTO room_action_history VALUES('h','r','u','boardCharacterVisibility','bc','visibility','{}','{}','t',NULL)"),
      db.prepare("INSERT INTO board_character_mutation_state VALUES('r','boardCharacterVisibility','bc','h')")
    ]);
    const tables=["asset_references","room_action_history","board_character_mutation_state"];
    const read=async()=>Promise.all(tables.map(async table=>(await db.prepare("SELECT * FROM "+table+" ORDER BY target_type").all()).results));
    const before=await read();
    await applyMigrations(db,name=>name.startsWith("0013_"));
    expect(await read()).toEqual(before);
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  }finally{await mf.dispose();}
});

it("adds positions to existing active characters without losing scene history, asset references or deletion triggers",async()=>{
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"placement-migration"}});
  try{
    const db=await mf.getD1Database("DB") as unknown as D1Database;
    await applyMigrations(db,name=>name.slice(0,4)<"0017");
    await db.batch([
      db.prepare("INSERT INTO players(id,display_name,created_at,updated_at) VALUES('u','KP','t','t')"),
      db.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('r','A','u','t','t')"),
      db.prepare("INSERT INTO player_assets VALUES('img','u','key','f','image/png',1,1,0,'t')"),
      db.prepare("INSERT INTO room_action_history VALUES('h','r','u','scene','r','update',?,'{}','t',NULL)").bind(JSON.stringify({mapAssetId:"img"})),
      db.prepare("INSERT INTO board_character_mutation_state VALUES('r','scene','r','h')"),
      db.prepare("INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES('lc','u','u','a','t','t')"),
      db.prepare("INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,creator_player_id,library_revision,created_at,updated_at) VALUES('bc','r','lc','a','{}','u',1,'t','t')")
    ]);
    await applyMigrations(db,name=>name.startsWith("0017_"));
    expect(await db.prepare("SELECT * FROM board_placements").first()).toMatchObject({board_id:"bc",x:60,y:60,z_index:100,position_revision:0});
    expect(await db.prepare("SELECT last_mutation_id FROM board_character_mutation_state").first("last_mutation_id")).toBe("h");
    const refs=()=>db.prepare("SELECT target_id FROM asset_references WHERE target_type='history'").first("target_id");
    expect(await refs()).toBe("h");
    await db.prepare("DELETE FROM room_action_history WHERE id='h'").run();
    expect(await refs()).toBeNull();
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  }finally{await mf.dispose();}
});
