import { describe, expect, it } from "vitest";
import { IacharaParseError, parseIacharaRenderedHtml } from "../src/worker/iachara-parser";

const fixture = `
<!doctype html><html><head><title>Test Sheet - iAchara</title></head><body>
<h1>Test Sheet</h1>
<table>
<tr><th>名前</th><td>Test Sheet</td></tr>
<tr><th>ふりがな</th><td>てすと</td><th>職業</th><td>探索者</td></tr>
<tr><th>年齢</th><td>24</td><th>性別</th><td>不明</td></tr>
<tr><th>STR</th><td>12</td><th>CON</th><td>13</td></tr>
<tr><th>POW</th><td>14</td><th>DEX</th><td>15</td></tr>
<tr><th>APP</th><td>10</td><th>SIZ</th><td>11</td></tr>
<tr><th>INT</th><td>16</td><th>EDU</th><td>17</td></tr>
<tr><th>SAN</th><td>70 / 99</td><th>HP</th><td>12 / 12</td></tr>
<tr><th>MP</th><td>14 / 14</td><th>DB</th><td>+1D4</td></tr>
<tr><th>アイデア</th><td>80</td><th>幸運</th><td>70</td></tr>
<tr><th>知識</th><td>85</td></tr>
</table>
<table>
<tr><tr><th>技能名</th><th>初期</th><th>職業</th><th>興味</th><th>成長</th><th>他</th><th>合計</th></tr>
<tr><td>目星</td><td>25</td><td>20</td><td>10</td><td>0</td><td>0</td><td>55</td></tr>
<tr><td>他の言語（英語）</td><td>1</td><td>0</td><td>40</td><td>0</td><td>0</td><td>41</td></tr>
</table>
</body></html>`;

describe("parseIacharaRenderedHtml", () => {
  it("maps basic values, derived values and skill point columns without shifting empty cells", () => {
    const sheet = parseIacharaRenderedHtml(fixture);
    expect(sheet.name).toBe("Test Sheet");
    expect(sheet.info).toContainEqual(["職業", "探索者"]);
    expect(sheet.abilities).toEqual({str:12,con:13,pow:14,dex:15,app:10,siz:11,int:16,edu:17});
    expect(sheet.derived).toEqual({san:70,hp:12,mp:14,damageBonus:"+1D4",idea:80,luck:70,knowledge:85});
    expect(sheet.skills[0]).toEqual({name:"目星",specialty:null,base:25,occupation:20,interest:10,growth:0,other:0,total:55});
    expect(sheet.skills[1]).toEqual({name:"他の言語",specialty:"英語",base:1,occupation:0,interest:40,growth:0,other:0,total:41});
    expect(sheet.portraitUrl).toBeNull();
  });

  it("fails closed when a required ability or derived value is missing", () => {
    expect(() => parseIacharaRenderedHtml("<h1>Incomplete</h1>")).toThrow(IacharaParseError);
  });

  it("fails closed when a skill row contains a shifted or unreadable value", () => {
    const withBlank = fixture.replace("<td>20</td><td>10</td>", "<td></td><td>10</td>");
    const parsed = parseIacharaRenderedHtml(withBlank);
    expect(parsed.skills[0]).toMatchObject({occupation:0,interest:10,growth:0,other:0,total:55});
    const malformed = fixture.replace("<td>20</td><td>10</td>", "<td>unknown</td><td>10</td>");
    expect(() => parseIacharaRenderedHtml(malformed)).toThrow(IacharaParseError);
  });

  it("rejects oversized rendered HTML", () => {
    expect(() => parseIacharaRenderedHtml("x".repeat(4_000_001))).toThrow(IacharaParseError);
  });
});
