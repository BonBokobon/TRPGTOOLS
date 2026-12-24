import { expect, it } from "vitest";
import { nextPlacement, type BoardMove } from "../src/shared/placement";

const before = {position:{x:1,y:2},zIndex:100,positionRevision:3};
const move: BoardMove = {kind:"board-character:move",boardCharacterId:"a",expectedRoomRevision:7,expectedPositionRevision:3};

it("keeps the unedited field and rounds board coordinates before detecting a change",()=>{
  expect(nextPlacement(before,{...move,zIndex:0})).toEqual({...before,zIndex:0,positionRevision:4});
  expect(nextPlacement(before,{...move,position:{x:1.0001,y:2}})).toBe(before);
  expect(nextPlacement(before,{...move,position:{x:-5.2346,y:1000000}})).toEqual({
    position:{x:-5.235,y:1000000},zIndex:100,positionRevision:4
  });
});

it("rejects empty, malformed, non-finite and oversized moves",()=>{
  for(const fields of [{},{position:null},{position:{x:1}},{position:{x:2,y:4,z:0}},
    {position:{x:"1",y:2}},{position:{x:Infinity,y:1}},{position:{x:0,y:-1000001}},
    {zIndex:1.1},{zIndex:1,actorPlayerId:"other"}]){
    expect(nextPlacement(before,{...move,...fields} as BoardMove)).toBeNull();
  }
});
