// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { initialApiUrl, setupApiField } from "../src/ui/login-api";

// 入室フォームの「APIのURL」（夏目さんの指定 2026-12-23）。最初から入れておき、「詳しい設定」にしまう。
describe("入室フォームの APIのURL", () => {
  it("?api= → 招待リンクの #…&api= → ビルドの既定 → 前に入室した値 の順に使う", () => {
    expect(initialApiUrl("?api=https://q.example", "#invite=t&api=https://h.example", "https://b.example", "https://l.example").value).toBe("https://q.example");
    expect(initialApiUrl("", "#invite=t&api=https://h.example", "https://b.example", "https://l.example").value).toBe("https://h.example");
    expect(initialApiUrl("", "#invite=t", "https://b.example", "https://l.example")).toEqual({ value: "https://b.example", fromLink: false });
    expect(initialApiUrl("", "#invite=t", "", "https://l.example")).toEqual({ value: "https://l.example", fromLink: false });
    expect(initialApiUrl("", "#invite=t", "", "")).toEqual({ value: "", fromLink: false });
  });
  it("リンクから来た値は、ビルドの既定か前に入室した値と同じオリジンのときだけ見慣れた値として扱う（ぼんさんのレビュー #95）", () => {
    expect(initialApiUrl("?api=https://api.example/", "", "https://api.example", "").fromLink).toBe(false);
    expect(initialApiUrl("?api=https://api.example", "", "", "https://api.example/").fromLink).toBe(false);
    expect(initialApiUrl("?api=https://attacker.example", "", "https://api.example", "https://api.example").fromLink).toBe(true);
    expect(initialApiUrl("", "#invite=t&api=https://attacker.example", "", "").fromLink).toBe(true);
    expect(initialApiUrl("?api=not-a-url", "", "https://api.example", "").fromLink).toBe(true);
  });
  it("値があれば「詳しい設定」は閉じ、なければ開く。空のまま入室を押したら開く", () => {
    const details = document.createElement("details");
    const input = document.createElement("input");
    input.type = "url"; input.required = true;
    details.appendChild(input);
    setupApiField(input, details, { value: "https://api.example", fromLink: false });
    expect(input.value).toBe("https://api.example");
    expect(details.open).toBe(false);
    input.value = "";
    input.checkValidity();
    expect(details.open).toBe(true);
    const empty = document.createElement("details");
    setupApiField(document.createElement("input"), empty, { value: "", fromLink: false });
    expect(empty.open).toBe(true);
  });
  it("リンクから来た見慣れない値は、開いて確かめてもらう一言を出す。見慣れた値に戻したら一言を消す", () => {
    const details = document.createElement("details");
    const input = document.createElement("input");
    details.appendChild(input);
    setupApiField(input, details, { value: "https://attacker.example", fromLink: true });
    expect(details.open).toBe(true);
    expect(details.querySelector(".api-link-note")?.textContent).toContain("KPから聞いたURL");
    setupApiField(input, details, { value: "https://api.example", fromLink: false });
    expect(details.open).toBe(false);
    expect(details.querySelector(".api-link-note")).toBeNull();
  });
  it("3つの入室フォームから「#invite= より後ろ」の説明を外し、APIのURLを「詳しい設定」に入れた", () => {
    for (const file of ["src/ui/characters/characters.html", "src/ui/board/board.html", "src/ui/images/images.html"]) {
      const html = readFileSync(file, "utf8");
      expect(html).not.toContain("より後ろを入力します");
      expect(html).toMatch(/<details id="api-field"><summary>詳しい設定<\/summary>\s*<label>APIのURL<input id="api"/);
    }
  });
});
