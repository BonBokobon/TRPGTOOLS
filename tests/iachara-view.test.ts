import { expect, it } from "vitest";
import { __test } from "../src/worker/iachara";
import { importBlocker, importSkills } from "../src/ui/characters/iachara";
import { locksmithHtml, martialArtsHtml, viewHtml } from "./iachara-view.fixture";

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
  const skills = viewHtml.slice(viewHtml.indexOf("<section>\n    <div><div><b>技能名"), viewHtml.indexOf("<section><h2>武器"));
  const sheet = parse(viewHtml.replace(skills, extra + skills + skills.replace("目星","聞き耳")));
  expect(sheet.skills.map(skill => skill.name)).toEqual(["目星","他の言語","聞き耳","他の言語"]);
  expect(sheet.derived.hp).toBe(13);
  expect(sheet.abilities.str).toBe(10);
  expect(sheet.info).toContainEqual(["職業","探偵"]);
});

it("技能見出しの装飾の有無で列の位置を変えない", () => {
  expect(parse(viewHtml.replaceAll(/<\/?b>/g, ""))).toEqual(parse(viewHtml));
  expect(() => parse(viewHtml.replace("<b>興味</b>", "<b>成長</b>"))).toThrow("skill-header");
});

it("名前のない技能は全欄が0か空欄の場合だけ読み飛ばす", () => {
  const unnamed = viewHtml.replace("目星", "");
  expect(() => parse(unnamed)).toThrow("skill-name");
  const empty = unnamed.replace(/value="(25|20|10|55)"/g, 'value="0"');
  expect(parse(empty).skills).toEqual(parse(viewHtml).skills.slice(1));
  expect(() => parse(empty.replace('value="0"', 'value="x"'))).toThrow("skill-name");
  expect(() => parse(empty.replace('value="0"', ""))).toThrow("skill-value");
});

it("その他だけ負でも合計が一致すれば取り込み、下限は−10000とする", () => {
  expect(parse(viewHtml.replace('value="3"', 'value="-5"').replace('value="46"', 'value="38"')).skills[1])
    .toMatchObject({other:-5,total:38});
  expect(parse(locksmithHtml({base:9980,other:-10000,total:0})).skills[0]).toMatchObject({other:-10000,total:0});
  expect(() => parse(locksmithHtml({base:9981,other:-10001,total:0}))).toThrow("skill-range");
  expect(() => parse(locksmithHtml({other:-5.5}))).toThrow("skill-number");
  expect(() => parse(locksmithHtml({total:17}))).toThrow("skill-total");
  expect(() => parse(locksmithHtml({other:-22,total:-1}))).toThrow("skill-number");
  expect(() => parse(locksmithHtml({other:-22,total:0}))).toThrow("skill-total");
});

it.each(["base","occupation","interest","growth"])("%sが負なら取り込みを止める", key => {
  expect(() => parse(locksmithHtml({[key]:-1}))).toThrow("skill-number");
});

const degree = "<div><div>学位</div><div>文学士</div></div>";
const noStandard = viewHtml.replace(/<div><p>.*?<\/p><\/div>/g, "").replace("<section>", degree + "<section>");

it("標準項目なしでも後続の追加項目を名前にしない", () => {
  expect(parse(noStandard)).toMatchObject({name:"架空 & 試験",info:[["ふりがな","かくう"]]});
  expect(parse(noStandard.replace("かくう",""))).toMatchObject({name:"架空 & 試験",info:[]});
  expect(() => parse(noStandard.replace("架空 &amp; 試験",""))).toThrow("name-missing");
  expect(() => parse(noStandard.replace("<div><div>かくう</div><div>架空 &amp; 試験</div></div>","")))
    .toThrow("name-missing");
});

it("追加項目のうち誕生日だけを基本情報に含める", () => {
  const birthday = "<div><div>誕生日</div><div>2月3日</div></div>";
  expect(parse(noStandard.replace(degree, degree + birthday)).info)
    .toEqual([["ふりがな","かくう"],["誕生日","2月3日"]]);
});

it("一部の能力値だけが描画されていても読み込み中を区別する", () => {
  expect(() => parse("<main><div>STR</div><div>10</div><div>Loading...</div></main>")).toThrow("loading");
  expect(parse(viewHtml.replace("架空 &amp; 試験", "Loading")).name).toBe("Loading");
  expect(parse(viewHtml.replace("HP STR 耐久力 MOV ビルド Loading...", "<div>Loading...</div>")).derived.hp).toBe(13);
});

it("こぶし（パンチ）は分野を名前に戻して標準技能として扱い、分類を求めない", () => {
  const sheet = parse(viewHtml.replace("目星", "こぶし（パンチ）")
    .replace('value="25"', 'value="50"').replace('value="55"', 'value="80"'));
  expect(sheet.skills[0]).toMatchObject({ name: "こぶし", specialty: "パンチ" });
  const items = importSkills(sheet, false);
  expect(items[0]).toMatchObject({ key: "fighting", name: "こぶし（パンチ）", specialty: null });
  expect(importBlocker(items, new Map(), false, false)).toBeNull();
});

it("括弧内まで同じ武道は重複で止める", () => {
  const items = importSkills(parse(martialArtsHtml("武道（立ち技）")), false);
  expect(items[0]).toMatchObject({ key: null, name: "武道（立ち技）", specialty: null });
  expect(importBlocker(items, new Map(), false, false)).toMatchObject({ kind: "duplicate" });
});

it.each([
  ["他の言語", "英語", "otherLanguage"],
  ["運転", "自動車", "driveAuto"],
  ["芸術", "絵画", "art"],
])("%sの括弧内は標準技能の分野として保つ", (name, specialty, key) => {
  const sheet = parse(viewHtml.replace("目星", `${name}（${specialty}）`));
  expect(importSkills(sheet, false)[0]).toMatchObject({ key, name, specialty });
});
