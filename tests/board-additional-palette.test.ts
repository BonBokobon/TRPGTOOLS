import { expect, it } from "vitest";
import { parseBoardPalette } from "../src/shared/board-palette";

it("preserves duplicate labels, inner spaces and unparsed commands, skipping blank lines",()=>{
  const text=" \r\n 判定　 choice[A, B]  \r判定\t  x3  1D6\n予備 {未定義\n  ";
  expect(parseBoardPalette(text)).toEqual({entries:[
    {name:"判定",expression:"choice[A, B]"},
    {name:"判定",expression:"x3  1D6"},
    {name:"予備",expression:"{未定義"},
  ],errors:[]});
  expect(parseBoardPalette(" \n　")).toEqual({entries:[],errors:[]});
});

it("counts graphemes, UTF-8 bytes, nonblank entries and original line numbers independently",()=>{
  const label="👩‍🚀".repeat(20);
  const limit="あ".repeat(1365)+"x";
  expect(parseBoardPalette("　"+limit+"  ").entries).toEqual([{name:"",expression:limit}]);
  expect(parseBoardPalette(limit+"y").errors[0]?.reason).toContain("4096");
  const text=label+" "+limit+"\n\n"+"名前 1D6\n".repeat(19);
  expect(parseBoardPalette(text).entries).toHaveLength(20);
  const overflow=parseBoardPalette(text+"超過 1D6\n 余分 2D6");
  expect(overflow.entries).toEqual([]);
  expect(overflow.errors.map(e=>e.line)).toEqual([22,23]);
  const bad=[label+"余 1","a\u00a0b 1","a "+limit+"y"," | "];
  expect(parseBoardPalette(bad.join("\n")).errors.map(e=>e.input)).toEqual(bad);
});
