// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { initialApiUrl, setupApiField } from "../src/ui/login-api";

// 入室フォームの「APIのURL」（夏目さんの指定 2026-12-23）。最初から入れておき、「詳しい設定」にしまう。
describe("入室フォームの APIのURL", () => {
  it("?api= → 招待リンクの #…&api= → ビルドの既定 → 前に入室した値 の順に使う", () => {
    expect(initialApiUrl("?api=https://q.example", "#invite=t&api=https://h.example", "https://b.example", "https://l.example")).toBe("https://q.example");
    expect(initialApiUrl("", "#invite=t&api=https://h.example", "https://b.example", "https://l.example")).toBe("https://h.example");
    expect(initialApiUrl("", "#invite=t", "https://b.example", "https://l.example")).toBe("https://b.example");
    expect(initialApiUrl("", "#invite=t", "", "https://l.example")).toBe("https://l.example");
    expect(initialApiUrl("", "#invite=t", "", "")).toBe("");
  });
  it("値があれば「詳しい設定」は閉じ、なければ開く。空のまま入室を押したら開く", () => {
    const details = document.createElement("details");
    const input = document.createElement("input");
    input.type = "url"; input.required = true;
    details.appendChild(input);
    setupApiField(input, details, "https://api.example");
    expect(input.value).toBe("https://api.example");
    expect(details.open).toBe(false);
    input.value = "";
    input.checkValidity();
    expect(details.open).toBe(true);
    const empty = document.createElement("details");
    setupApiField(document.createElement("input"), empty, "");
    expect(empty.open).toBe(true);
  });
  it("3つの入室フォームから「#invite= より後ろ」の説明を外し、APIのURLを「詳しい設定」に入れた", () => {
    for (const file of ["src/ui/characters/characters.html", "src/ui/board/board.html", "src/ui/images/images.html"]) {
      const html = readFileSync(file, "utf8");
      expect(html).not.toContain("より後ろを入力します");
      expect(html).toMatch(/<details id="api-field"><summary>詳しい設定<\/summary>\s*<label>APIのURL<input id="api"/);
    }
  });
});
