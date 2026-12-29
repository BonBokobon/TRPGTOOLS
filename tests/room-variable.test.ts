import { expect, it } from "vitest";
import { variableCallers, variableProblem } from "../src/shared/room-variable";
import { expand, variableExpression } from "../src/worker/dice-engine";
import type { RoomVariable, BoardCharacter } from "../src/shared/models";

const def = (name:string, expression="1") => ({id:name,name,expression});

it("checks both ends of a room variable chain, including late registrations", () => {
  expect(variableProblem([def("A")],def("B","{A}+1D4"))).toBeUndefined();
  expect(variableProblem([def("A"),def("B","{A}")],def("C","{B}"))).toBe("VARIABLE_DEPTH");
  expect(variableProblem([def("A"),def("C","{B}")],def("B","{A}"))).toBe("VARIABLE_DEPTH");
  expect(variableProblem([def("C","{B}"),def("B","{A}")],def("A"))).toBe("VARIABLE_DEPTH");
  expect(variableProblem([def("A","{B}")],def("B","{A}"))).toBe("VARIABLE_CYCLE");
  expect(variableProblem([def("A"),def("B","{A}")],def("A","{B}"))).toBe("VARIABLE_CYCLE");
});

it("allows changes at the limit and distinguishes case without accepting unreferenceable names", () => {
  const full = Array.from({length:50},(_,i)=>def("v"+i));
  expect(variableProblem(full,def("v0","2"))).toBeUndefined();
  expect(variableProblem(full,def("extra"))).toBe("VARIABLE_LIMIT");
  expect(variableProblem([def("HP")],def("hp"))).toBeUndefined();
  expect(variableProblem([def("HP")],{...def("other"),name:"HP"})).toBe("VARIABLE_NAME_CONFLICT");
  expect(variableProblem([],def("🐙".repeat(30)))).toBeUndefined();
  for (const name of ["","{HP}","a\nb","🐙".repeat(31)]) expect(variableProblem([],def(name))).toBe("VARIABLE_LABEL");
});


it("validates decimal bounds exactly and parses formulas without rolling",()=>{
  for (const value of ["0","-0.000001","1000000000000","-999999999999.999999","{運}+1d4","({回避}+1)D6","2*3-1"])
    expect(variableExpression(value),value).toBe(value);
  expect(variableExpression(" 1D6 × {運 × 2} + 1 ")).toBe("1D6*{運 × 2}+1");
  for(const v of ["","1.0000001","1e6","1000000000000.000001","-1000000000001","1 2","abc","1D6 text","1D","?","{}","{ }","{a","1/0","1D6/0","201D6","0D1","1D10001","1++2","(1+3","1DD6"])
    expect(variableExpression(v),v).toBeNull();
});

it("counts only room definitions, not character values or missing labels, toward two levels",()=>{
  const defs=[def("A","{B}"),def("B","{運}+{未登録}")] as RoomVariable[];
  const character={snapshot:{},statusSettings:{additionalStatuses:[{label:"運",currentValue:7}]}} as BoardCharacter;
  const result=expand("1D1+{A}",defs,character);
  expect(result.invalid).toBe(false);
  expect(result.referenced).toBe(true);
  expect(result.detail.expanded).toBe("1D1+(((7)+(0)))");
  expect(result.detail.zeroReplacements.map(e=>e.label)).toEqual(["未登録"]);
  expect(expand("{A}",[...defs,def("運","1") as RoomVariable],character).invalid).toBe(true);
});

it("finds each indirect caller once, even with legacy cycles",()=>{
  const defs=[def("A","{C}"),def("B","{A}+{A}"),def("C","{B}"),def("D","{B}+{C}")];
  expect(variableCallers(defs,"A")).toEqual(["B","C","D"]);
});

it("rechecks the entire affected branch but still permits repairing legacy definitions",()=>{
  const defs=[def("A","2"),def("B","{A}-1"),def("C","{B}D6")];
  const valid=(text:string)=>variableExpression(text)!==null;
  expect(variableProblem(defs,def("A","3"),valid)).toBe("VARIABLE_DEPTH");
  expect(variableProblem(defs,def("B","0"),valid)).toBe("VARIABLE_VALUE");
  expect(variableProblem(defs,def("B","{運}+1"),valid)).toBeUndefined();
  expect(variableProblem(defs,def("別件","1"),valid)).toBeUndefined();
  expect(variableProblem([def("B","{A}D6")],def("A","0"),valid)).toBe("VARIABLE_VALUE");
});

it("limits each numeric literal, not reference labels or arithmetic results",()=>{
  for (const expression of ["(1000000000001)", "1D6-1000000000000.000001","{運}+(-1000000000001)"])
    expect(variableExpression(expression)).toBeNull();
  for (const expression of ["1D6+1000000000000","1000000000000*2","{1000000000001}+1","(999999999999.999999)"])
    expect(variableExpression(expression)).toBe(expression);
});
