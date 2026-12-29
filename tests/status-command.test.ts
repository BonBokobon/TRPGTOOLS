import { describe, expect, it } from "vitest";
import { isStatusCommand, parseStatusCommand } from "../src/shared/status-command";
import { statusCommand } from "../src/worker/status-command";
import { defaultSettings } from "../src/worker/status-settings";
import type { BoardCharacterSnapshot } from "../src/shared/models";

const snapshot = {derived:{san:{current:60},hp:{current:4},mp:{current:null}}} as BoardCharacterSnapshot;
const settings = defaultSettings();
settings.additionalStatuses.push({id:"a",label:"幸運",currentValue:10,maxValue:12},
  {id:"b",label:"HP+1",currentValue:2,maxValue:null});
const run = (text:string) => statusCommand(text,snapshot,settings);

describe("status commands",()=>{
  it("matches exact labels including operators and allows signed assignment", async()=>{
    expect(await run(":HP-10")).toMatchObject({patch:{currentValues:{hp:-6}}});
    expect(await run(":MP=-4")).toMatchObject({patch:{currentValues:{mp:-4}}});
    expect(await run(":幸運=999")).toMatchObject({patch:{additionalStatuses:[{id:"a",currentValue:999}]}});
    expect(await run(":HP+1-2")).toMatchObject({patch:{additionalStatuses:[{id:"b",currentValue:0}]}});
    expect(await run("  :SAN = 2d1 + 5 - 1D1 ")).toEqual({patch:{currentValues:{san:6}},draws:["2D1[1,1]","1D1[1]"],memo:""});
    expect(snapshot.derived.san.current).toBe(60);
    expect(settings.additionalStatuses[0].currentValue).toBe(10);
  });
  it("evaluates the entire right side and distinguishes unset from zero",async()=>{
    expect(await run(":SAN-1d1+2")).toMatchObject({patch:{currentValues:{san:57}}});
    expect(await run(":MP+1")).toEqual({error:"STATUS_UNSET"});
    expect(await run(":HP-1d6")).toMatchObject({draws:[expect.stringMatching(/^1D6\[[1-6]\]$/)]});
  });
  it("separates notes from arithmetic and keeps their contents literal",async()=>{
    expect(await run(":SAN-1d1 + 2 ダメージ  + {HP}")).toEqual({
      patch:{currentValues:{san:57}},draws:["1D1[1]"],memo:"ダメージ  + {HP}"
    });
    expect(await run(":HP=1d1　説明")).toMatchObject({memo:"説明"});
    expect(await run(":幸運=7\t説明")).toMatchObject({memo:"説明"});
    for(const text of [":)",":そうだね","：SAN-1d6",":未知-1",":STR=1",":hp=2",":幸運=7"])
      expect(isStatusCommand(text)).toBe(false);
    expect(isStatusCommand(":幸運=7",settings.additionalStatuses)).toBe(true);
    expect(isStatusCommand(":正気 度-1",[{label:"正気 度"}])).toBe(true);
    expect(parseStatusCommand(":未知-1",settings.additionalStatuses)).toBeNull();
  });
  it("keeps invalid commands out of ordinary chat",()=>{
    expect(isStatusCommand("こんにちは:HP+3")).toBe(false);
    for(const text of [":HP",":ＳＡＮ-1",":HP=1 2",":HP=1 * 2",":SAN-1 ＋ 2",":HP=1.5",":HP+1\n:MP-1",":HP=0d4",
      ":HP=201D6",":SAN=200D1+1D1",":HP=1D10001",":HP=1D0",":HP-1d6+",":HP={SAN}",":HP=3*2",":HP++3",":HP--3"]){
      expect(isStatusCommand(text)).toBe(true);
      expect(parseStatusCommand(text,settings.additionalStatuses),text).toBeNull();
    }
  });
  it("checks result bounds and safe arithmetic",async()=>{
    expect(await run(":HP=-1000000000")).toMatchObject({patch:{currentValues:{hp:-1_000_000_000}}});
    for(const text of [":HP+1000000000",":HP=-1000000001",":HP=9007199254740991+2-9007199254740991"])
      expect(await run(text)).toEqual({error:"STATUS_OUT_OF_RANGE"});
  });
});
