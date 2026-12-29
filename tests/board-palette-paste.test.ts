import { describe, expect, it } from "vitest";
import { parseBoardPalette } from "../src/shared/board-palette";
import { previewCcfoliaPalette } from "../src/ui/board/palette-paste";

const json = (commands: unknown) => JSON.stringify({
  kind: "character", data: {name:"非公開名",memo:"秘密",params:[{label:"値",value:"秘密"}],commands}
});

describe("ココフォリアの追加パレット変換",()=>{
  it("編集中の行に追記し、表示名へ移した説明を式から外す",()=>{
    const current="  既存\t1D4  \r\n";
    const input="  CCB<={目星} 【目 星】  \r\n\r\nS1D6　目星\r{個 数}D6\t攻 撃\n1d100";
    for(const clipboard of [input,json(input)]){
      const result=previewCcfoliaPalette(current,clipboard);
      expect(result).toEqual({ok:true,added:4,draft:current+"目星 CCB<={目星}\n目星 S1D6\n攻撃 {個 数}D6\n1d100 1d100"});
    }
  });
  it("式内の空白、繰り返し、選択肢とステータスの加減算を維持する",()=>{
    const input=["Sx3  1D6 【連撃】","choice 東  西","choice[南, 北] 方角","ＣＣＢ＜＝６５　目星",
      ":SAN-1d6 + 2 ダメージ",":侵蝕率+12 戦闘"].join("\n");
    const result=previewCcfoliaPalette("前 1D6",input,[{label:"侵蝕率"}]);
    expect(result).toEqual({ok:true,added:6,draft:[
      "前 1D6","連撃 Sx3  1D6","choice東西 choice 東  西","方角 choice[南, 北]","目星 ＣＣＢ＜＝６５",
      "ダメージ :SAN-1d6 + 2","戦闘 :侵蝕率+12"
    ].join("\n")});
  });
  it("入力欄と貼り付け元の行番号を分け、エラー時は一部だけ追加しない",()=>{
    const current="\n未完成\r\n";
    const long="あ".repeat(21);
    const commands=" 1D6 "+long+" \n\n //攻撃=3 \r\n/ var 目標値 20\n1D6 攻撃";
    const result=previewCcfoliaPalette(current,json(commands));
    if(result.ok)throw new Error("invalid paste succeeded");
    expect(result.commands).toBe(commands);
    expect(result.errors.map(e=>[e.source,e.line,e.input])).toEqual([
      ["current",2,"未完成"],["paste",1," 1D6 "+long+" "],["paste",3," //攻撃=3 "],["paste",4,"/ var 目標値 20"]
    ]);
    expect(result.errors.every(e=>e.reason)).toBe(true);
    expect(result).not.toHaveProperty("draft");
    expect(JSON.stringify(result)).not.toContain("秘密");
  });
  it("合算20行と20書記素の境界を既存の保存処理と共有する",()=>{
    const current="既存 1D4\n".repeat(19);
    const ok="1D6 "+"👩‍🚀".repeat(20);
    const result=previewCcfoliaPalette(current,ok);
    if(!result.ok)throw new Error("valid paste failed");
    expect(parseBoardPalette(result.draft).entries).toHaveLength(20);
    expect(previewCcfoliaPalette(current,ok+"\n\n1D8\n1D10")).toMatchObject({
      ok:false,errors:[{line:3,input:"1D8"},{line:4,input:"1D10"}]
    });
  });
  it("空入力、壊れたJSON、駒以外を追加せず、駒の他の情報を返さない",()=>{
    for(const input of ["  \n",json(""),json(42),json(null),"["+json("1D6")+"]",json("1D6").slice(0,-1),json("1D6").replace("character","scene")]){
      const result=previewCcfoliaPalette("前 1D4",input);
      expect(result).toMatchObject({ok:false,commands:"",errors:[{source:"paste",input:""}]});
      expect(JSON.stringify(result)).not.toContain("秘密");
    }
  });
});

it("空欄名を全種類に使え、普通の発言は本文を削らず貼り付ける",()=>{
  const result=previewCcfoliaPalette("| 1D6\n| :SAN-2","こんにちは　みんな\n:未知-1\n1D6 【|】");
  if(!result.ok)throw new Error(JSON.stringify(result.errors));
  expect(parseBoardPalette(result.draft)).toEqual({entries:[
    {name:"",expression:"1D6"},{name:"",expression:":SAN-2"},{name:"",expression:"こんにちは　みんな"},
    {name:"",expression:":未知-1"},{name:"|",expression:"1D6"}
  ],errors:[]});
  expect(parseBoardPalette("| ").errors).toHaveLength(1);
  expect(previewCcfoliaPalette("","あ".repeat(1366))).toMatchObject({ok:false,errors:[{line:1}]});
});
