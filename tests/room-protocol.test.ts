import { describe, expect, it } from "vitest";
import { applyEvent, initialRoomState, parseCommand, snapshotOf } from "../src/worker/room-protocol";

describe("room protocol", () => {
  it("rejects malformed, oversized, and unsupported commands", () => {
    expect(parseCommand("{")).toBeNull();
    expect(parseCommand(" ".repeat(64 * 1024 + 1))).toBeNull();
    expect(parseCommand(JSON.stringify({type:"room:command",commandId:"1",expectedRevision:0,event:{kind:"unknown"}}))).toBeNull();
  });
  it("applies events with monotonically increasing revisions", () => {
    const state=initialRoomState("room-1");
    const next=applyEvent(state,{kind:"log:append",log:{id:"log-1",content:"hello"}});
    expect(next.revision).toBe(1);
    expect(next.logs).toHaveLength(1);
    expect(state.logs).toHaveLength(0);
  });
  it("caps retained log entries and omits internal dedupe state from snapshots", () => {
    let state=initialRoomState("room-1");
    for(let i=0;i<5002;i++) state=applyEvent(state,{kind:"log:append",log:{id:String(i)}});
    expect(state.logs).toHaveLength(5000);
    expect(snapshotOf(state)).not.toHaveProperty("recentCommandIds");
  });
  it("updates and removes room variables", () => {
    let state=initialRoomState("room-1");
    state=applyEvent(state,{kind:"room-variable:upsert",variable:{id:"v1",name:"難易度",expression:"50"}});
    expect(state.variables.v1).toBeTruthy();
    state=applyEvent(state,{kind:"room-variable:remove",variableId:"v1"});
    expect(state.variables.v1).toBeUndefined();
  });
});
