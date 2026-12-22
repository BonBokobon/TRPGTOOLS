import { DynamicLoader as Loader } from "bcdice";
import type GameSystem from "bcdice/lib/game_system";

// The package's dynamic loader uses runtime require(), unavailable in Workers.
class CthulhuLoader extends Loader {
  async dynamicImport() { await import("bcdice/lib/bcdice/game_system/Cthulhu"); }
  async dynamicImportI18n() {
    return (await import("bcdice/lib/bcdice/i18n/Cthulhu.ja_jp.json")).default;
  }
}
let game: Promise<GameSystem> | undefined;
export function loadGame() {
  return game ??= new CthulhuLoader().dynamicLoad("Cthulhu");
}

import type { BoardCharacter, RoomVariable } from "../shared/models";
import type { DiceFailure } from "../shared/dice-notices";
import { skillCurrentValue } from "../shared/skills";

export class RollError extends Error {
  constructor(readonly code: DiceFailure) { super(code); }
}

export interface Step { expression: string; dice: number[]; total: number | null }
export interface Detail {
  original: string;
  expanded: string;
  system: string;
  zeroReplacements: {label: string; offset: number}[];
  steps: Step[];
  outerExpression?: string;
  finalText?: string;
  activeExpression?: string;
}

export function expand(original: string, variables: RoomVariable[], character?: BoardCharacter) {
  const values = new Map<string,string>();
  if (character) {
    const {derived, abilities, skills} = character.snapshot;
    for (const skill of skills ?? []) values.set(skill.name, String(skillCurrentValue(skill)));
    for (const [key,value] of Object.entries(abilities ?? {})) {
      const delta = value.temporaryChanges.reduce((sum, change) => sum + change.amount, 0);
      values.set(key.toUpperCase(), String((value.base ?? 0) + value.increase + delta));
    }
    for (const key of ["hp","mp","san"] as const) values.set(key.toUpperCase(), String(derived?.[key]?.current ?? 0));
    for (const entry of character.statusSettings?.additionalStatuses ?? []) values.set(entry.label,String(entry.currentValue));
  }
  const room = new Map(variables.map(v => [v.name,v.expression]));
  const detail: Detail = {original, expanded:"", system:"Cthulhu", zeroReplacements:[], steps:[]};
  let referenced = false;
  let invalid = false;
  let budget = 16384;
  function visit(text: string, stack: string[]): string {
    budget -= text.length;
    if (budget < 0) { invalid = true; referenced = !!character; return ""; }
    return text.replace(/\{([^{}]+)\}/g, (_, label: string, offset: number) => {
      const definition = room.get(label);
      if (stack.length >= 2 || stack.includes(label)) {
        invalid = true;
        referenced = !!character;
        return "";
      }
      if (definition !== undefined) return "(" + visit(definition, [...stack,label]) + ")";
      const value = values.get(label);
      if (value !== undefined) referenced = true;
      else detail.zeroReplacements.push({label,offset});
      return "(" + (value ?? "0") + ")";
    });
  }
  detail.expanded = visit(original,[]);
  return {detail,referenced,invalid:invalid || /[{}]/.test(detail.expanded)};
}

type Node = number | {op: string; left: Node; right: Node; dynamic: boolean};
const dynamic = (node: Node) => typeof node !== "number" && node.dynamic;
function arithmetic(op: string, a: number, b: number) {
  const result = op==="+" ? a+b : op==="-" ? a-b : op==="*" ? a*b : Math.floor(a/b);
  if (!Number.isSafeInteger(result)) throw new RollError("DICE_INVALID_EXPRESSION");
  return result;
}
function validate(value:number, count:boolean) {
  if (!Number.isInteger(value) || value<1 || value>(count ? 200 : 10000))
    throw new RollError(count ? "DICE_COUNT_INVALID" : "DICE_SIDES_INVALID");
  return value;
}

// Dice bind more tightly than multiplication and division. Parentheses override
// precedence, so 1D3*3 and 1D(3*3) produce different trees without trial rolls.
function parse(text: string) {
  let pos=0, nested=false, nodes=0;
  function expression(min: number, level: number): Node {
    if (++nodes>128 || level>32) throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
    let left: Node;
    if (text[pos]==="(") {
      pos++;
      left=expression(0,level+1);
      if (text[pos++]!==")") throw new RollError("DICE_INVALID_EXPRESSION");
    } else if (text[pos]==="D") left=1;
    else if ((text[pos]==="-" || text[pos]==="+") && !min) left=0;
    else {
      const digits=/^\d+/.exec(text.slice(pos))?.[0];
      if (!digits) throw new RollError("DICE_INVALID_EXPRESSION");
      pos+=digits.length;
      left=Number(digits);
      if (!Number.isSafeInteger(left)) throw new RollError("DICE_INVALID_EXPRESSION");
    }
    while (pos<text.length) {
      const op=text[pos];
      const prec=op==="D"?3:"*/".includes(op)?2:"+-".includes(op)?1:0;
      if (!prec || prec<min) break;
      pos++;
      const right=expression(prec+1,level+1);
      if (op==="D") {
        if (typeof left==="number") validate(left,true);
        if (typeof right==="number") validate(right,false);
        nested ||= dynamic(left) || dynamic(right);
      }
      if (op!=="D" && typeof left==="number" && typeof right==="number") left=arithmetic(op,left,right);
      else left={op,left,right,dynamic:true};
    }
    return left;
  }
  const root=expression(0,0);
  if (pos!==text.length) throw new RollError("DICE_INVALID_EXPRESSION");
  function check(node:Node,depth:number) {
    if (typeof node==="number") return;
    if (depth>2) throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
    if (node.op==="/" && node.right===0) throw new RollError("DICE_INVALID_EXPRESSION");
    const next=depth+Number(node.op==="D");
    check(node.left,next);
    check(node.right,next);
  }
  if (nested) check(root,0);
  return {root,nested};
}

export async function evaluate(detail:Detail, secret:boolean, checkpoint:(drawing:boolean)=>Promise<void>) {
  const source=detail.expanded.trim();
  // Keep choice strings, labels and the stored original/expanded expression intact.
  const input=/^s?(?:choice|repeat|rep\d|x\d)/i.test(source) ? source :
    source.split(/\s+/)[0].replace(/×/g,"*").replace(/÷/g,"/");
  if (!input || /[\r\n]/.test(detail.original)) throw new RollError("DICE_INVALID_EXPRESSION");
  const text=(secret ? input.slice(1) : input).toUpperCase();
  const simple=/^[\dD()+*/-]+$/.test(text) && text.includes("D");
  const tree=simple ? parse(text) : null;
  if ((!simple && /D\([^)]*D|D\d+[^)]*\)D/.test(text)) || (tree?.nested && secret))
    throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
  const game=await loadGame();
  async function roll(command:string, inner:boolean) {
    detail.activeExpression=command;
    await checkpoint(true);
    let result;
    try { result=game.eval(command); }
    catch { throw new RollError("DICE_EVALUATION_FAILED"); }
    if (!result || (result.secret && !secret)) throw new RollError("DICE_EVALUATION_FAILED");
    const dice=result.rands.map(([value])=>value);
    const total=inner || /^S?\d*D\d+$/i.test(command) ? dice.reduce((a,b)=>a+b,0) : null;
    detail.steps.push({expression:command,dice,total});
    delete detail.activeExpression;
    if (inner) await checkpoint(false);
    return {result,dice,total};
  }
  async function resolve(node:Node):Promise<number> {
    if (typeof node==="number") return node;
    const a=await resolve(node.left);
    const b=await resolve(node.right);
    if (node.op!=="D") {
      detail.activeExpression=a+node.op+b;
      const value=arithmetic(node.op,a,b);
      delete detail.activeExpression;
      return value;
    }
    detail.activeExpression=a+"D"+b;
    const count=validate(a,true), sides=validate(b,false);
    const step=await roll(count+"D"+sides,true);
    if (step.dice.length!==count || step.total===null) throw new RollError("DICE_EVALUATION_FAILED");
    return step.total;
  }
  // BCDice can silently return 1 for division by zero. Keep the resolved
  // outer counts so a divisor containing dice can be checked without rerolling.
  const counts=new Map<Node,number>();
  let checkDivisor=false;
  async function outer(node:Node):Promise<string> {
    if (typeof node==="number") return String(node);
    if (node.op==="D") {
      const count=await resolve(node.left);
      const sides=await resolve(node.right);
      detail.activeExpression=count+"D"+sides;
      counts.set(node,count);
      return validate(count,true)+"D"+validate(sides,false);
    }
    if (node.op==="/" && dynamic(node.right)) checkDivisor=true;
    return "("+await outer(node.left)+node.op+await outer(node.right)+")";
  }
  let command=input;
  if (tree?.nested) command=await outer(tree.root);
  detail.outerExpression=command;
  const {result,dice}=await roll(command,false);
  if (tree && checkDivisor) {
    let offset=0;
    function fromDraws(node:Node):number {
      if (typeof node==="number") return node;
      if (node.op!=="D") return arithmetic(node.op,fromDraws(node.left),fromDraws(node.right));
      const count=counts.get(node);
      if (!count || offset+count>dice.length) throw new RollError("DICE_EVALUATION_FAILED");
      const start=offset;
      offset+=count;
      return dice.slice(start,offset).reduce((sum,value)=>sum+value,0);
    }
    detail.activeExpression=command;
    fromDraws(tree.root);
    if (offset!==dice.length) throw new RollError("DICE_EVALUATION_FAILED");
    delete detail.activeExpression;
  }
  detail.finalText=result.text;
  if (/^s?choice/i.test(command)) {
    // BCDice indexes the remaining choices after each draw without replacement.
    const remaining=Array.from({length:result.rands[0]?.[1] ?? 0},(_,index)=>index+1);
    const positions=result.rands.map(([value,sides])=>{
      if (sides!==remaining.length || value<1 || value>sides) throw new RollError("DICE_EVALUATION_FAILED");
      return remaining.splice(value-1,1)[0];
    });
    if (!positions.length) throw new RollError("DICE_EVALUATION_FAILED");
    return {dice:positions,outcome:""};
  }
  const outcome=result.critical?"決定的成功":result.fumble?"致命的失敗":result.success?"成功":result.failure?"失敗":"";
  return {dice,outcome};
}
