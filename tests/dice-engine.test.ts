import { describe,expect,it,vi } from "vitest";
import { expand,evaluate } from "../src/worker/dice-engine";
import type { RoomVariable } from "../src/shared/models";

describe("BCDice 6th edition",()=>{
  it.each(["1D6","CCB<=50","(8/2)D(4+6)","S1D6","2D(1D4+2)","((1D6)D6)D(1D4+1D4)"])("evaluates %s",async expression=>{
    const {detail}=expand(expression,[]);
    const checkpoint=vi.fn(async()=>{});
    const {dice}=await evaluate(detail,expression.startsWith("S"),checkpoint);
    expect(dice.length).toBeGreaterThan(0);
    expect(checkpoint).toHaveBeenCalledTimes(2*detail.steps.length-1);
    for(const step of detail.steps.slice(0,-1)) expect(step.total).toBe(step.dice.reduce((a,b)=>a+b,0));
  });
  it("expands occurrences independently and records missing labels",async()=>{
    const {detail}=expand("({A}+{A}+{gone})D6",[{name:"A",expression:"1D4"} as RoomVariable]);
    await evaluate(detail,false,async()=>{});
    expect(detail.steps).toHaveLength(3);
    expect(detail.zeroReplacements[0].label).toBe("gone");
    expect(detail.steps[2].dice).toHaveLength(detail.steps[0].total!+detail.steps[1].total!);
  });
  it.each(["(((1D6)D6)D6)D6","S(1D6)D6","(1D6)D6<=10","(1D6)D0","201D6","1D10001"])("rejects %s before drawing",async expression=>{
    const {detail}=expand(expression,[]);
    const checkpoint=vi.fn(async()=>{});
    await expect(evaluate(detail,expression.startsWith("S"),checkpoint)).rejects.toThrow();
    expect(checkpoint).not.toHaveBeenCalled();
  });
  it("does not attempt the outer roll after a failed write",async()=>{
    const {detail}=expand("(1D6+2)D6",[]);
    await expect(evaluate(detail,false,async drawing=>{if(!drawing) throw Error("save");})).rejects.toThrow("save");
    expect(detail.steps).toHaveLength(1);
    expect(detail.outerExpression).toBeUndefined();
  });
});
