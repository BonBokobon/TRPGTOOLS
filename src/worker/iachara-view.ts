import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

type Element = Tree.Element;
const ignored = new Set(["script","style","noscript","template","svg","head","nav","footer","textarea"]);
const columns = ["技能名", "初期", "職業", "興味", "成長", "他", "合計"];
const stats = new Set(["STR","CON","POW","DEX","APP","SIZ","INT","EDU"]);
const derived = new Set(["HP","MP","DB","アイデア","幸運","知識","正気度"]);

const otherSection = /^(武器|武器・防具|所持品|メモ|追加メモ)$/;

function children(node: Tree.ParentNode): Element[] {
  return node.childNodes.filter((n): n is Element => "tagName" in n && !ignored.has(n.tagName));
}

function direct(node: Element): string {
  return node.childNodes.map(n => "value" in n ? n.value : "").join("").trim();
}

function text(node: Element): string {
  return node.childNodes.map(n => "value" in n ? n.value :
    "tagName" in n && !ignored.has(n.tagName) ? text(n) : "").join("").trim();
}

function inputValue(node: Element): string | undefined {
  if (node.tagName === "input") {
    const value = node.attrs.find(a => a.name === "value");
    if (!value) throw new Error("skill-value");
    return value.value.trim();
  }
  const values = children(node).map(inputValue).filter(v => v !== undefined);
  if (values.length > 1) throw new Error("skill-cell");
  return values[0];
}

// 列のずれは空欄の0と区別する。旧形式と同じ行に戻してから内訳を検査する。
function skillRows(groups: Element[][]): string[][] {
  const rows = [columns];
  for (const group of groups) {
    const cells = group.map(col => children(col).slice(1));
    if (cells.some(col => col.length !== cells[0].length)) throw new Error("skill-count");
    for (let i = 0; i < cells[0].length; i++) {
      const label = cells[0][i];
      const name = text(label);
      const specialty = inputValue(label);
      const numbers = cells.slice(1).map(col => {
        const value = inputValue(col[i]);
        if (value === undefined) throw new Error("skill-value");
        return value;
      });
      if (!name && !specialty && numbers.every(value => /^0*$/.test(value.normalize("NFKC")))) continue;
      if (!name || /^(技能|技能名|合計|小計)$/.test(name)) throw new Error("skill-name");
      rows.push([specialty ? name + "〈" + specialty + "〉" : name, ...numbers]);
    }
  }
  return rows;
}

export function readIacharaView(html: string, infoLabels: Set<string>) {
  const nodes: Element[] = [];
  function visit(node: Tree.ParentNode, depth: number) {
    if (depth > 128 || nodes.length > 50000) throw new Error("view-size");
    const items = children(node);
    // 独立した別セクションは、技能の前にあっても数値の候補にしない。
    const first = items[0];
    if (first && /^(section|div)$/.test(node.nodeName) && /^h[1-6]$/.test(first.tagName)
        && otherSection.test(direct(first))) return;
    for (const el of items) {
      nodes.push(el);
      visit(el, depth + 1);
    }
  }
  visit(parse(html), 0);
  if (nodes.some(n => n.tagName === "h1" && text(n) === "非公開シートです")) throw new Error("private");
  const end = nodes.findIndex(n => otherSection.test(direct(n)) && /^(div|h[1-6])$/.test(n.tagName));
  const sheet = end < 0 ? nodes : nodes.slice(0, end);
  const labels = new Set(sheet.map(n => direct(n).replace(/[：:]$/, "").trim()));
  if (labels.has("MOV") && labels.has("ビルド")) throw new Error("edition7");
  if (!labels.has("技能名") && !nodes.some(n => n.tagName === "table") &&
      sheet.some(n => /^(Loading(?:\.{3}|…)?|building api service\.\.\.)$/i.test(direct(n)))) throw new Error("loading");

  // 列の先頭の div が見出し。内側の b などを見出しの階層と取り違えない。
  const columnTitle = (col: Element) => {
    const heading = children(col)[0];
    if (col.tagName !== "div" || heading?.tagName !== "div" ||
        children(heading).some(child => child.tagName === "div")) return undefined;
    return text(heading);
  };
  const groups: Element[][] = [];
  let firstColumn: Element | undefined;
  for (const el of sheet) {
    const siblings = children(el);
    const start = siblings.findIndex(n => columnTitle(n) === columns[0]);
    if (start < 0) continue;
    const group = siblings.slice(start, start + columns.length);
    if (columns.some((label, i) => !group[i] || columnTitle(group[i]) !== label)) {
      throw new Error("skill-header");
    }
    firstColumn ??= group[0];
    groups.push(group);
  }
  if (!firstColumn) return null; // 従来の表形式
  const profile = sheet.slice(0, sheet.indexOf(firstColumn));
  const info: string[][] = [];
  const fields = new Map<string,string>();
  let boundary = profile.length;
  const put = (key: string, value: string) => {
    if (fields.has(key)) throw new Error("duplicate-field");
    if (key !== "DB" && !/^\d+(?:\s*\/\s*\d+)?$/.test(value.normalize("NFKC"))) throw new Error("field-number");
    fields.set(key, value);
  };
  for (const [i, el] of profile.entries()) {
    const label = direct(el);
    const next = profile[i + 1];
    const pair = next && el.parentNode === next.parentNode && el.tagName === next.tagName;
    if (pair && ((el.tagName === "p" && infoLabels.has(label)) ||
                 (el.tagName === "div" && label === "誕生日"))) {
      boundary = Math.min(boundary, i);
      info.push([label, text(next)]);
    } else if (pair && el.tagName === "div" && stats.has(label)) {
      boundary = Math.min(boundary, i);
      put(label, text(next));
    }
    // 正気度と不定領域は同じ親に並ぶ。直前のテキストだけをラベルにする。
    let preceding = "";
    for (const child of el.childNodes) {
      if ("value" in child) preceding += child.value;
      if (!("tagName" in child)) continue;
      const key = preceding.trim().replace(/[：:]$/, "").trim();
      if (child.tagName === "span" && derived.has(key)) {
        boundary = Math.min(boundary, i);
        put(key, text(child));
      }
      preceding = "";
    }
  }
  // 追加項目も同じ div の組で名前の後に並ぶ。先頭の組が不明なら後続で補わない。
  const first = profile.findIndex((el, i) => i + 1 < boundary && el.tagName === "div" &&
    profile[i + 1].tagName === "div" && el.parentNode === profile[i + 1].parentNode &&
    !children(el).length && !children(profile[i + 1]).length);
  const kana = profile[first];
  const name = profile[first + 1];
  if (!kana || !direct(name)) throw new Error("name-missing");
  // 標準項目による区切りがなく「学位」などの項目名と区別できない場合は停止する。
  if (profile[boundary]?.tagName !== "p" && /\p{Script=Han}/u.test(direct(kana))) {
    throw new Error("name-missing");
  }
  if (direct(kana)) info.unshift(["ふりがな", direct(kana)]);
  return { name: direct(name), tables: [info, [...fields], skillRows(groups)] };
}
