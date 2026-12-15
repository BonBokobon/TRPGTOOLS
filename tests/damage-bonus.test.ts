import { describe, expect, it } from "vitest";
import { calculateDamageBonusExpression, isValidDamageBonusModifier } from "../src/shared/damage-bonus";
describe("damage bonus modifier",()=>{
 it("accepts BCDice dice, arithmetic, parentheses, rounding and variable references",()=>{
  for(const value of ["1D6+2","({STR}-10)/2","{武器補正}*2","-1D4","1/2F+5/10R","1/2U","(2D6+1)*2","D6/2C","{人数}D6","1D{面数}","{人数}D{面数}","D{面数}"])expect(isValidDamageBonusModifier(value),value).toBe(true);
 });
 it("allows empty modifiers and rejects unsupported commands and malformed expressions",()=>{
  for(const value of ["","   ","0"])expect(isValidDamageBonusModifier(value)).toBe(true);
  for(const value of ["2D6>=7","choice[A,B]","S2D6","x5 2D6","1D6+","(1D6","1/2U","{ }","1D6/2FF","1/2Z"])expect(isValidDamageBonusModifier(value),value).toBe(false);
  expect(isValidDamageBonusModifier("1".repeat(129))).toBe(false);
 });
 it("composes signed terms and preserves the legacy override until modifier input exists",()=>{
  expect(calculateDamageBonusExpression("+1D4","1D6+2")).toBe("+1D4+1D6+2");
  expect(calculateDamageBonusExpression("-1D6","-1D4")).toBe("-1D6-1D4");
  expect(calculateDamageBonusExpression("0","({STR}-10)/2")).toBe("+({STR}-10)/2");
  expect(calculateDamageBonusExpression("+1D4","","+2D6")).toBe("+2D6");
  expect(calculateDamageBonusExpression("","")).toBe("0");
 });
});
