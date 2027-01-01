import { expect, it } from "vitest";
import { __test } from "../src/worker/iachara";
import { viewHtml } from "./iachara-view.fixture";

const parse = __test.parseIacharaHtml;
it("PC版のプロフィール、能力値、派生値と列ごとの技能を取得する", () => {
  expect(parse(viewHtml)).toEqual({
    name: "架空 & 試験",
    info: [["ふりがな","かくう"],["職業","探偵"],["年齢","25"],["性別","不明"],["身長","170"],
      ["体重","60"],["出身","架空市"],["髪の色","黒"],["瞳の色","青"],["肌の色","白"]],
    abilities: {str:10,con:11,pow:12,dex:13,app:14,siz:15,int:16,edu:17},
    derived: {san:55,hp:13,mp:12,damageBonus:"+1D4",idea:80,luck:60,knowledge:85},
    skills: [
      {name:"目星",specialty:null,base:25,occupation:20,interest:10,growth:0,other:0,total:55},
      {name:"他の言語",specialty:"架空語",base:1,occupation:40,interest:0,growth:2,other:3,total:46},
    ],
    portraitUrl:null,warnings:[],
  });
});

it("空のふりがなと省略された基本情報を読み飛ばす", () => {
  const sheet = parse(viewHtml.replace("かくう", "").replace("<p>職業</p><p>探偵</p>", ""));
  expect(sheet.name).toBe("架空 & 試験");
  expect(sheet.info.map(([key]) => key)).not.toContain("ふりがな");
  expect(sheet.info.map(([key]) => key)).not.toContain("職業");
});

it("武器やメモから欠落した能力値や派生値を補わない", () => {
  expect(() => parse(viewHtml.replace("<div>STR</div>", ""))).toThrow("missing:ability:str");
  expect(() => parse(viewHtml.replace("<span>HP <span>13</span></span>", ""))).toThrow("missing:derived:hp");
});

it("技能のセル欠落や合計の不一致を拒否する", () => {
  expect(() => parse(viewHtml.replace('<div><input disabled value="25"></div>', ""))).toThrow("skill-count");
  expect(() => parse(viewHtml.replace('value="46"', 'value="47"'))).toThrow("skill-total");
  expect(() => parse(viewHtml.replace('value="25"', ""))).toThrow("skill-value");
});

it("描画用の通信先は入力URLにも転送先にもできない", () => {
  for (const host of ["apiv3.iachara.com", "identitytoolkit.googleapis.com", "securetoken.googleapis.com"]) {
    const url = "https://" + host + "/view/123";
    expect(__test.allowedIacharaUrl(url)).toBeNull();
    expect(__test.isAllowedRedirect({url})).toBe(false);
  }
});

it("武器・所持品・メモが技能より先でも読み取らず、複数の技能群を結合する", () => {
  const extra = viewHtml.slice(viewHtml.indexOf("<section><h2>武器"), viewHtml.indexOf("</main>"));
  const skills = viewHtml.slice(viewHtml.indexOf("<section>\n    <div><div>技能名"), viewHtml.indexOf("<section><h2>武器"));
  const sheet = parse(viewHtml.replace(skills, extra + skills + skills.replace("目星","聞き耳")));
  expect(sheet.skills.map(skill => skill.name)).toEqual(["目星","他の言語","聞き耳","他の言語"]);
  expect(sheet.derived.hp).toBe(13);
  expect(sheet.abilities.str).toBe(10);
  expect(sheet.info).toContainEqual(["職業","探偵"]);
});
