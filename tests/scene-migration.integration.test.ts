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
