import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// 帯の文字は2枚重ね（下の段と、塗った幅だけ見せる上の段）。ボタンの共通の余白や行の高さが下の段だけにかかると、
// 2枚の文字がずれる（夏目 12-24）。帯のボタンでは余白を0にし、行の高さを帯の高さにそろえる。
const css = readFileSync(new URL("../src/ui/board/board.css", import.meta.url), "utf8");
const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{([^}]*)\\}`))?.[1] ?? "";

it("帯のボタンはボタン共通の余白を消し、行の高さを帯の高さにする", () => {
  const button = rule("button.bd-bar-edit");
  expect(button).toMatch(/(^|;)padding:0(;|$)/);
  // font:inherit のあとに line-height を書く（前に書くと font で上書きされる）
  expect(button.indexOf("line-height:19px")).toBeGreaterThan(button.indexOf("font:inherit"));
  expect(rule(".bd-bar")).toContain("height:19px");
});

it("下の段と上の段の文字は同じ箱の大きさで重なる", () => {
  const words = rule(".bd-bar-words");
  expect(words).toContain("height:100%");
  expect(words).toContain("line-height:19px");
  expect(rule(".bd-bar-fill")).toContain("inset:0");
});
