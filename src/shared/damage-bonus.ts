/** BCDice-compatible damage-bonus modifier syntax and composition helpers. */
const MAX_DAMAGE_BONUS_MODIFIER_LENGTH = 128;
type Token = { type: "number" | "dice" | "variable" | "operator" | "rounding" | "left" | "right"; value: string };
function tokenize(source: string): Token[] | null {
 const tokens: Token[] = [];
 for(let i=0;i<source.length;){
  const ch=source[i];
  // BCDice permits a variable in either side of a simple NdM term.
  const diceMatch=source.slice(i).match(/^(?:(?:[0-9]+)|(?:\{[^{}\r\n]+\}))?[dD](?:[0-9]+|\{[^{}\r\n]+\})/u);
  if(diceMatch){tokens.push({type:"dice",value:diceMatch[0]});i+=diceMatch[0].length;continue;}
  if(/\s/u.test(ch)){i++;continue;}
  if(ch==="("){tokens.push({type:"left",value:ch});i++;continue;}
  if(ch===")"){tokens.push({type:"right",value:ch});i++;continue;}
  if("+-*/".includes(ch)){tokens.push({type:"operator",value:ch});i++;continue;}
  if(ch==="{"){
   const end=source.indexOf("}",i+1);if(end<0)return null;
   const label=source.slice(i+1,end);if(!label.trim()||/[{}\r\n\u2028\u2029]/u.test(label))return null;
   tokens.push({type:"variable",value:label});i=end+1;continue;
  }
  if(/[0-9]/u.test(ch)){
   let end=i;while(/[0-9]/u.test(source[end]??""))end++;
   if(source[end]==="D"||source[end]==="d"){
    let sideEnd=end+1;while(/[0-9]/u.test(source[sideEnd]??""))sideEnd++;
    if(sideEnd===end+1)return null;
    tokens.push({type:"dice",value:source.slice(i,sideEnd)});i=sideEnd;continue;
   }
   tokens.push({type:"number",value:source.slice(i,end)});i=end;continue;
  }
  if(ch==="D"||ch==="d"){
   let end=i+1;while(/[0-9]/u.test(source[end]??""))end++;
   if(end===i+1)return null;
   tokens.push({type:"dice",value:source.slice(i,end)});i=end;continue;
  }
  if(/[FCRU]/iu.test(ch)){tokens.push({type:"rounding",value:ch.toUpperCase()});i++;continue;}
  return null;
 }
 return tokens;
}
/** Validate syntax only; variable existence and dice semantics are resolved at roll time. */
export function isValidDamageBonusModifier(value:unknown):value is string {
 if(typeof value!=="string"||value.length>MAX_DAMAGE_BONUS_MODIFIER_LENGTH||/[\r\n\u2028\u2029]/u.test(value))return false;
 if(!value.trim())return true;
 const tokens=tokenize(value);if(!tokens?.length)return false;
 let index=0;const peek=()=>tokens[index];const consume=()=>tokens[index++];
 const parseExpression=():boolean=>{
  if(!parseTerm())return false;
  while(peek()?.type==="operator"&&(peek()!.value==="+"||peek()!.value==="-")){consume();if(!parseTerm())return false;}
  return true;
 };
 const parseTerm=():boolean=>{
  if(!parseUnary())return false;
  while(peek()?.type==="operator"&&(peek()!.value==="*"||peek()!.value==="/")){
   const op=consume()!.value;if(!parseUnary())return false;
   if(op==="/"&&peek()?.type==="rounding")consume();
   else if(op==="*"&&peek()?.type==="rounding")return false;
  }
  return true;
 };
 const parseUnary=():boolean=>{
  if(peek()?.type==="operator"&&(peek()!.value==="+"||peek()!.value==="-")){consume();return parseUnary();}
  return parsePrimary();
 };
 const parsePrimary=():boolean=>{
  const token=peek();if(!token)return false;
  if(token.type==="number"||token.type==="dice"||token.type==="variable"){consume();return true;}
  if(token.type==="left"){consume();if(!parseExpression()||peek()?.type!=="right")return false;consume();return true;}
  return false;
 };
 return parseExpression()&&index===tokens.length;
}
function significant(term:string):boolean{return term.trim()!==""&&term.trim()!=="0";}
function signed(term:string):string{const value=term.trim();return /^[+-]/u.test(value)?value:`+${value}`;}
/** Compose the BCDice expression. Legacy overrides remain authoritative until modifier is explicitly set. */
export function calculateDamageBonusExpression(automatic:string,modifier:string,legacyOverride:string|null=null):string{
 if(!modifier.trim()&&legacyOverride!==null)return legacyOverride;
 const terms=[automatic,modifier].filter(significant);if(!terms.length)return "0";
 return terms.map((term)=>signed(term)).join("");
}
