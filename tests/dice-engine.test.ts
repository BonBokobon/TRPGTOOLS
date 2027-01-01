import { legacyFighting } from "./helpers/fighting";
import { describe,expect,it,vi } from "vitest";
import { expand,evaluate } from "../src/worker/dice-engine";
import type { BoardCharacter, RoomVariable } from "../src/shared/models";

describe("こぶしの技能参照",()=>{
  it.each(["こぶし","こぶし(パンチ)","こぶし（パンチ）"])("%s の駒で3表記と同名項目の優先順位を保つ",name=>{
    const fighting={...legacyFighting(),name,specialty:name==="こぶし"?"パンチ":null};
    const character={snapshot:{skills:[fighting]}} as BoardCharacter;
    const roll=(label:string,vars:RoomVariable[]=[])=>expand("1d100<={"+label+"}",vars,character).detail.expanded;
    for(const label of ["こぶし","こぶし（パンチ）","こぶし(パンチ)"])expect(roll(label)).toBe("1d100<=(70)");
    const custom={...legacyFighting(),key:null,isCustom:true,specialty:null,baseValue:10};
    for(const skills of [[custom,fighting],[fighting,custom]]){
      character.snapshot.skills=skills;
      expect(roll("こぶし")).toBe("1d100<=(30)");
    }
    character.statusSettings={additionalStatuses:[{label:"こぶし",currentValue:40}]} as BoardCharacter["statusSettings"];
    expect(roll("こぶし")).toBe("1d100<=(40)");
    expect(roll("こぶし",[{name:"こぶし",expression:"90"} as RoomVariable])).toBe("1d100<=(90)");
  });
});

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

describe("入れ子の四則演算（#86）", () => {
  const run = async (expression:string) => {
    const {detail}=expand(expression,[]);
    const result=await evaluate(detail,false,async()=>{});
    return {detail,...result};
  };

  it.each(["((1D6)*3)D3","(1D6*3)D3","((1D6)×3)D3"])("内側は1回だけ振り、出目を3倍する %s",async expression=>{
    const {detail,dice}=await run(expression);
    expect(detail.original).toBe(expression);
    expect(detail.steps).toHaveLength(2);
    const inner=detail.steps[0];
    expect(inner.expression).toBe("1D6");
    expect(inner.dice).toHaveLength(1);
    expect(dice).toHaveLength(inner.dice[0]*3);
    expect(detail.outerExpression).toBe(dice.length+"D3");
  });

  it("ダイスと四則演算の優先順を区別する",async()=>{
    const rolled=await run("1D3×3");
    expect(rolled.detail.outerExpression).toBe("1D3*3");
    expect(rolled.detail.finalText).toMatch(new RegExp("＞ "+rolled.dice[0]*3+"$"));
    expect((await run("1D(3×3)")).detail.finalText).toMatch(/^\(1D9\)/);
    const nested=await run("(1D1+1)D1×3");
    expect(nested.detail.steps.map(step=>step.expression)).toEqual(["1D1","(2D1*3)"]);
    expect(nested.dice).toEqual([1,1]);
    expect(nested.detail.finalText).toMatch(/＞ 6$/);
  });

  it("乗算を加算より優先し、左右の内側ロールを順に保存する",async()=>{
    const {detail}=await run("(1+1D1*2)D(2D1×3+1)");
    expect(detail.steps.map(step=>step.expression)).toEqual(["1D1","2D1","3D7"]);
  });

  it("変数名と選択肢の記号を変えない",async()=>{
    const {detail}=expand("{×}D1",[{name:"×",expression:"1D1×3"} as RoomVariable]);
    await evaluate(detail,false,async()=>{});
    expect(detail.expanded).toBe("(1D1×3)D1");
    expect(detail.outerExpression).toBe("3D1");
    expect((await run("choice[×,÷]")).detail.outerExpression).toBe("choice[×,÷]");
  });

  it.each(["(1D1*201)D1","1D(1D1×10001)","(1D1*0)D6"])("動的な範囲外で外側を振らない %s",async expression=>{
    const {detail}=expand(expression,[]);
    await expect(evaluate(detail,false,async()=>{})).rejects.toThrow(/DICE_(COUNT|SIDES)_INVALID/);
    expect(detail.steps).toHaveLength(1);
    expect(detail.outerExpression).toBeUndefined();
  });
});

describe("個数と面数の除算",()=>{
  it.each([
    ["(5D1÷2*2)D1","4D1"],
    ["1D(5D1/2*2)","1D4"],
    ["(5/2*2)D(1D1)","4D1"],
    ["(5D1/2/2)D1","1D1"],
    ["(1D1/(2D1)+1)D1","1D1"],
  ])("除算のたびに切り捨てる %s",async(expression,outer)=>{
    const {detail}=expand(expression,[]);
    await evaluate(detail,false,async()=>{});
    expect(detail.outerExpression).toBe(outer);
  });
  it("個数が0になったら内側のみ履歴に残す",async()=>{
    const {detail}=expand("(1D1÷2)D6",[]);
    await expect(evaluate(detail,false,async()=>{})).rejects.toThrow("DICE_COUNT_INVALID");
    expect(detail.steps).toEqual([{expression:"1D1",dice:[1],total:1}]);
    expect(detail.activeExpression).toBe("0D6");
    expect(detail.outerExpression).toBeUndefined();
  });
});

it.each(["(1D1*201)D(1D1)","(1D1×2)D(1D1÷2)"])("個数・面数の検査で計算済みの出目を保持する %s",async expression=>{
  const {detail}=expand(expression,[]);
  await expect(evaluate(detail,false,async()=>{})).rejects.toThrow(/DICE_(COUNT|SIDES)_INVALID/);
  expect(detail.steps.map(step=>step.total)).toEqual([1,1]);
  expect(detail.outerExpression).toBeUndefined();
});

it.each(["(1D1*3)D(1/2)","(1D1×3)D6<=5","S(1D1×3)D6","(1D1×3)D(100*101)"])("静的な不正や未対応の構文は振る前に拒否する %s",async expression=>{
  const {detail}=expand(expression,[]);
  const checkpoint=vi.fn(async()=>{});
  await expect(evaluate(detail,expression.startsWith("S"),checkpoint)).rejects.toThrow();
  expect(checkpoint).not.toHaveBeenCalled();
});

describe("入れ子の除算の境界（#86）",()=>{
  it.each([
    ["(1D1)D1/2",0],
    ["(5D1)D1÷2*2",4],
    ["(7D1)D1/2/2",1],
    ["((1D1)D1-4)/2",-2],
    ["((1D1-4)/2+3)D1",1],
    ["(5D1)D1/(1D1+1)*2",4],
  ] as const)("割るたびに負の無限大方向へ切り捨てる %s",async(expression,total)=>{
    const {detail}=expand(expression,[]);
    await evaluate(detail,false,async()=>{});
    expect(detail.steps).toHaveLength(2);
    expect(detail.finalText).toMatch(new RegExp("＞ "+total+"$"));
  });
  it.each([
    ["(1D1/0)D6",0],["(1D1)D6÷(2-2)",0],
    ["(1D1/(1D1-1))D6",2],["(2D1)D1/(1D1-1)",2],
  ] as const)("ゼロ除算では抽選済みの段階だけを残す %s",async(expression,steps)=>{
    const {detail}=expand(expression,[]);
    await expect(evaluate(detail,false,async()=>{})).rejects.toThrow("DICE_INVALID_EXPRESSION");
    expect(detail.steps).toHaveLength(steps);
    expect(detail.finalText).toBeUndefined();
  });
});

describe("ルーム変数の小数計算",()=>{
  async function run(expression:string,value="0.5"){
    const {detail}=expand(expression,[{name:"補正",expression:value} as RoomVariable]);
    const result=await evaluate(detail,expression.startsWith("S"),async()=>{});
    return {...result,detail};
  }
  it.each([
    ["1D1+{補正}+{補正}","0.5",2],
    ["1D1+{補正}*2","0.5",2],
    ["1D1+{補正}*3*2","0.5",4],
    ["1D1+{補正}*{補正}*4","0.5",2],
    ["1D1+{補正}*{補正}*1000000000000","0.000001",2],
    ["1D1+{補正}*2/2*2","1.5",3],
    ["1D1+{補正}/2*4","1.5",1],
    ["1D1-{補正}","1.2",-1],
    ["1D1+{補正}*3","-0.5",-1],
    ["1D1+{補正}*100","0.29",30],
    ["1D1+{補正}+0.7","0.3",2],
    ["S1D1+{補正}","0.8",1],
    ["C({補正}+{補正})","0.75",1],
    ["C(-{補正}/1)","1.5",-2],
    ["C({補正}/(-2))","3.5",-2],
    ["({補正}+1)D1","0.5",1],
    ["1D(1+{補正})","0.5",1],
    ["(1D1+{補正})D1","1.5",2],
  ] as const)("%s / %s",async(expression,value,total)=>{
    const {detail}=await run(expression,value);
    expect(detail.finalText).toMatch(new RegExp("＞ "+total+"$"));
  });
  it("小数の目標値を切り捨ててBCDiceで判定する",async()=>{
    const {detail,dice}=await run("CCB<={補正}","60.9");
    expect(detail.outerExpression).toBe("CCB<=60");
    expect(dice).toHaveLength(1);
    expect(detail.steps).toHaveLength(1);
    expect((await run("1D1<={補正}","1.5")).outcome).toBe("成功");
  });
  it("個数・面数の切り捨て後の範囲違反と0除算では振らない",async()=>{
    for(const expression of ["1D1+0.5D6","1D0.5","1D1/(0.5-0.5)"]){
      const checkpoint=vi.fn(async()=>{});
      await expect(evaluate(expand(expression,[]).detail,false,checkpoint)).rejects.toThrow();
      expect(checkpoint).not.toHaveBeenCalled();
    }
  });
});
