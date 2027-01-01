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
    // 旧形式の駒でも、別名より実際に登録した同名の技能・ステータスを優先する。
    const fighting = skills?.find(skill => skill.key === "fighting");
    if (fighting) {
      const value = String(skillCurrentValue(fighting));
      for (const label of ["こぶし", "こぶし（パンチ）", "こぶし(パンチ)"]) values.set(label, value);
    }
    for (const skill of skills ?? []) {
      if (skill !== fighting || !values.has(skill.name)) values.set(skill.name, String(skillCurrentValue(skill)));
    }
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
      if (definition !== undefined && (stack.length >= 2 || stack.includes(label))) {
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

type Node = number | {op: string; left: Node; right: Node; dynamic: boolean; fixed?:Decimal};
const dynamic = (node: Node) => typeof node !== "number" && node.dynamic;
// Store a decimal as an integer over a power of ten. Products retain the
// combined precision. BigInt division needs an adjustment for negative floors.
type Decimal = {value:bigint; scale:bigint};
function decimal(value:bigint, scale=1n):Decimal {
  if (value>BigInt(Number.MAX_SAFE_INTEGER)*scale || value<BigInt(Number.MIN_SAFE_INTEGER)*scale)
    throw new RollError("DICE_INVALID_EXPRESSION");
  return {value,scale};
}
function floorRatio(a:bigint,b:bigint) {
  if (!b) throw new RollError("DICE_INVALID_EXPRESSION");
  const q=a/b;
  return (a<0n)!==(b<0n) && a%b!==0n ? q-1n : q;
}
function operate(op:string,a:Decimal,b:Decimal) {
  if (op==="*") return decimal(a.value*b.value,a.scale*b.scale);
  if (op==="/") return decimal(floorRatio(a.value*b.scale,b.value*a.scale));
  if (op!=="+" && op!=="-") throw new RollError("DICE_INVALID_EXPRESSION");
  const scale=a.scale>b.scale?a.scale:b.scale;
  const left=a.value*(scale/a.scale), right=b.value*(scale/b.scale);
  return decimal(op==="+"?left+right:left-right,scale);
}
function constant(node:Node) {
  return typeof node==="number" ? decimal(BigInt(node)) : node.fixed;
}
function fixedNode(fixed:Decimal):Node {
  return {op:"constant",fixed,left:0,right:0,dynamic:false};
}
function whole(n:Decimal) { return Number(floorRatio(n.value,n.scale)); }
function decimalText({value,scale}:Decimal) {
  const n=value<0n ? -value : value;
  const fraction=String(n%scale).padStart(String(scale).length-1,"0").replace(/0+$/,"");
  return (value<0n?"-":"")+String(n/scale)+(fraction?"."+fraction:"");
}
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
function parse(text: string, definition = false) {
  let pos=0, nested=false, nodes=0;
  const exact=text.includes(".");
  if ((exact || definition) && /DD/.test(text)) throw new RollError("DICE_INVALID_EXPRESSION");
  function expression(min: number, level: number): Node {
    if (++nodes>128 || level>32) throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
    let left: Node;
    if (definition && text[pos]==="?") {
      // Unknown at registration time. Never evaluate a definition to validate it.
      pos++;
      left={op:"reference",left:0,right:0,dynamic:true};
    } else if (text[pos]==="(") {
      pos++;
      left=expression(0,level+1);
      if (text[pos++]!==")") throw new RollError("DICE_INVALID_EXPRESSION");
    } else if (text[pos]==="D") left=1;
    else if ((text[pos]==="-" || text[pos]==="+") && !min) {
      if (exact) {
        // A leading sign applies before multiplication/division: -1.5/1 floors to -2.
        const sign=text[pos++];
        const term=expression(3,level+1);
        const value=constant(term);
        left=sign==="+" ? term : value!==undefined ? fixedNode(decimal(-value.value,value.scale))
          : {op:"-",left:0,right:term,dynamic:true};
      } else left=0;
    }
    else {
      const digits=/^\d+(?:\.\d{1,6})?/.exec(text.slice(pos))?.[0];
      if (!digits || (definition && !validVariableNumber(digits))) throw new RollError("DICE_INVALID_EXPRESSION");
      pos+=digits.length;
      if (exact) {
        const [integer,fraction=""]=digits.split(".");
        if (integer.replace(/^0+/, "").length>16) throw new RollError("DICE_INVALID_EXPRESSION");
        left=fixedNode(decimal(BigInt(integer+fraction),10n**BigInt(fraction.length)));
      } else {
        left=Number(digits);
        if (!Number.isSafeInteger(left)) throw new RollError("DICE_INVALID_EXPRESSION");
      }
    }
    while (pos<text.length) {
      const op=text[pos];
      const prec=op==="D"?3:"*/".includes(op)?2:"+-".includes(op)?1:0;
      if (!prec || prec<min) break;
      pos++;
      const right=expression(prec+1,level+1);
      const a=op==="D" || exact ? constant(left) : undefined;
      const b=op==="D" || exact || definition ? constant(right) : undefined;
      if ((definition || exact) && op==="/" && b?.value===0n) throw new RollError("DICE_INVALID_EXPRESSION");
      if (op==="D") {
        if (a!==undefined) validate(whole(a),true);
        if (b!==undefined) validate(whole(b),false);
        nested ||= dynamic(left) || dynamic(right);
      }
      if (exact && op!=="D" && a!==undefined && b!==undefined) left=fixedNode(operate(op,a,b));
      else if (op!=="D" && typeof left==="number" && typeof right==="number") left=arithmetic(op,left,right);
      else left={op,left,right,dynamic:op==="D" || dynamic(left) || dynamic(right)};
    }
    return left;
  }
  const root=expression(0,0);
  if (pos!==text.length) throw new RollError("DICE_INVALID_EXPRESSION");
  function check(node:Node,depth:number) {
    if (typeof node==="number" || node.fixed!==undefined) return;
    if (depth>2) throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
    if (node.op==="/" && node.right===0) throw new RollError("DICE_INVALID_EXPRESSION");
    const next=depth+Number(node.op==="D");
    check(node.left,next);
    check(node.right,next);
  }
  if (nested) check(root,0);
  return {root,nested};
}

// Check literal tokens before arithmetic folding. Intermediate results can exceed 10^12.
function validVariableNumber(unsigned:string) {
  const [whole,fraction=""]=unsigned.split(".");
  return fraction.length<=6 && BigInt(whole+fraction.padEnd(6,"0"))<=1_000_000_000_000_000_000n;
}

/** Syntax only. Keep reference labels intact, including spaces and operator characters. */
export function variableExpression(source:string):string | null {
  const raw=source.trim();
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
    return validVariableNumber(raw.replace(/^[+-]/,"")) ? raw : null;
  }
  if (!raw || /[\r\n\u2028\u2029]/.test(raw)) return null;
  const labels:string[]=[];
  const masked=raw.replace(/\{([^{}]+)\}/g,(label,name:string)=>{
    if (!name.trim()) return label;
    labels.push(label);
    return "?";
  });
  if (/[^0-9.dD()+*/×÷?\s-]|[.\d]\s+[.\d]/.test(masked) || (masked.match(/\?/g)?.length??0)!==labels.length) return null;
  const compact=masked.replace(/\s/g,"").replace(/×/g,"*").replace(/÷/g,"/");
  try { parse(compact.toUpperCase(),true); } catch { return null; }
  let index=0;
  return compact.replace(/\?/g,()=>labels[index++]);
}

export async function evaluate(detail:Detail, secret:boolean, checkpoint:(drawing:boolean)=>Promise<void>) {
  const source=detail.expanded.trim();
  // Keep choice strings, labels and the stored original/expanded expression intact.
  const input=/^s?(?:choice|repeat|rep\d|x\d)/i.test(source) ? source :
    source.split(/\s+/)[0].replace(/×/g,"*").replace(/÷/g,"/");
  if (!input || /[\r\n]/.test(detail.original)) throw new RollError("DICE_INVALID_EXPRESSION");
  const text=(secret ? input.slice(1) : input).toUpperCase();
  const fractional=/\d\.\d/.test(text) && !/^(?:CHOICE|REPEAT|REP\d|X\d)/.test(text);
  const simple=/^[\dD()+*/-]+$/.test(text) && text.includes("D");
  const tree=simple ? parse(text) : null;
  if ((!simple && !fractional && /D\([^)]*D|D\d+[^)]*\)D/.test(text)) || (tree?.nested && secret))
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
  if (fractional) {
    const check=/^(CCB?)(<=|>=|<|>|=)(.+)$/.exec(text);
    const comparison=/^([^<>=]+)(<=|>=|<|>|=)([^<>=]+)$/.exec(text);
    const calc=/^C(\(.+\))$/.exec(text);
    const body=check?.[3] ?? calc?.[1] ?? comparison?.[1] ?? text;
    const left=parse(body);
    const right=!check && comparison ? parse(comparison[3]) : null;
    if ((left.nested && (secret || comparison || calc)) || right?.nested ||
        (check && dynamic(left.root)) || (right && dynamic(right.root)) ||
        (!check && !calc && !dynamic(left.root))) throw new RollError("DICE_UNSUPPORTED_EXPRESSION");

    const dice:number[]=[];
    async function resolveFixed(node:Node, inner=false):Promise<Decimal> {
      if (typeof node==="number") return decimal(BigInt(node));
      if (node.fixed!==undefined) return node.fixed;
      const a=await resolveFixed(node.left,inner || node.op==="D");
      const b=await resolveFixed(node.right,inner || node.op==="D");
      detail.activeExpression=decimalText(a)+node.op+decimalText(b);
      if (node.op!=="D") return operate(node.op,a,b);
      const count=validate(whole(a),true), sides=validate(whole(b),false);
      const step=await roll(count+"D"+sides,true);
      if (step.dice.length!==count || step.total===null) throw new RollError("DICE_EVALUATION_FAILED");
      if (!inner) dice.push(...step.dice);
      return decimal(BigInt(step.total));
    }
    detail.outerExpression=input;
    const value=await resolveFixed(left.root);
    if (check) {
      const command=(secret?"S":"")+check[1]+check[2]+whole(value);
      detail.outerExpression=command;
      const rolled=await roll(command,false);
      detail.finalText=rolled.result.text;
      return {dice:rolled.dice,outcome:outcomeOf(rolled.result)};
    }
    let outcome="";
    if (right && comparison) {
      const goal=whole(await resolveFixed(right.root));
      const total=whole(value);
      const pass=({"<=":total<=goal,">=":total>=goal,"<":total<goal,">":total>goal,"=":total===goal})[comparison[2]];
      outcome=pass?"成功":"失敗";
    }
    delete detail.activeExpression;
    detail.finalText="("+input+") ＞ "+(dice.length?"["+dice.join(",")+"] ＞ ":"")+whole(value)+(outcome?" ＞ "+outcome:"");
    return {dice,outcome};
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
  return {dice,outcome:outcomeOf(result)};
}

function outcomeOf(result:{critical:boolean;fumble:boolean;success:boolean;failure:boolean}) {
  return result.critical?"決定的成功":result.fumble?"致命的失敗":result.success?"成功":result.failure?"失敗":"";
}
