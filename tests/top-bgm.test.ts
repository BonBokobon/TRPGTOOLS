// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

const html = readFileSync("index.html", "utf8");

const storage = new Map<string, string>();

function openTop(block = false) {
  document.body.innerHTML = html;
  const music = document.querySelector("audio")!;
  const button = document.querySelector<HTMLButtonElement>(".tp-bgm")!;
  let paused = true;
  Object.defineProperty(music, "paused", { get: () => paused });
  music.play = vi.fn(async () => {
    if (block) {
      block = false;
      throw new DOMException("Autoplay blocked", "NotAllowedError");
    }
    paused = false;
    music.dispatchEvent(new Event("play"));
  });
  music.pause = vi.fn(() => {
    paused = true;
    music.dispatchEvent(new Event("pause"));
  });
  // Run only the music script, without following the invite redirect.
  const script = Array.from(document.scripts).find(s => s.textContent?.includes("top-music"))!;
  const start = new Function("document", "location", "localStorage", script.textContent!);
  start(document, location, {getItem: storage.get.bind(storage), setItem: storage.set.bind(storage)});
  return { music, button };
}

beforeEach(() => {
  storage.clear();
  location.hash = "";
});

it("TOPでループ再生し、手動停止を次回まで覚える", () => {
  const { music, button } = openTop();
  expect(music.getAttribute("src")).toBe("manual/assets/baeb-steps.mp3");
  expect(music.loop).toBe(true);
  expect(music.volume).toBe(0.25);
  expect(button.textContent).toBe("BGMを停止");
  button.click();
  expect(music.paused).toBe(true);
  const next = openTop();
  expect(next.music.play).not.toHaveBeenCalled();
  next.button.click();
  expect(next.music.paused).toBe(false);
  expect(openTop().music.paused).toBe(false);
});

it("自動再生を拒否されてもボタンから再生できる", async () => {
  const { music, button } = openTop(true);
  await Promise.resolve();
  expect(button.textContent).toBe("BGMを再生");
  button.click();
  expect(music.paused).toBe(false);
});

it("招待リンクで盤面へ移動するときは曲を読み込まない", () => {
  location.hash = "#invite=test";
  const { music } = openTop();
  expect(music.preload).toBe("none");
  expect(music.play).not.toHaveBeenCalled();
});
