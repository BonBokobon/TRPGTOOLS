// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { tokenElement } from "../src/ui/board/tokens";

afterEach(() => document.body.replaceChildren());

function setup(position = { x: 250, y: 200 }, editable = true) {
  const send = vi.fn().mockResolvedValue(undefined);
  const stage = document.createElement("div");
  document.body.appendChild(stage);
  const token = tokenElement(document.createElement("span"), "探索者", "c",
    { position, positionRevision: 2, zIndex: 100 }, editable, () => 7, send, vi.fn());
  stage.appendChild(token);
  const key = (key, shiftKey = false, repeat = false) =>
    token.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, repeat }));
  stage.getBoundingClientRect = () => ({width: 2000, left: -100, top: 50});
  const pointer = (type, x, y) => token.dispatchEvent(new MouseEvent("pointer" + type,
    {clientX: x, clientY: y, bubbles: true}));
  return { token, send, key, pointer };
}

it.each([
  ["ArrowRight", false, 260, 200], ["ArrowLeft", true, 200, 200],
  ["ArrowUp", false, 250, 190], ["ArrowDown", true, 250, 250],
])("moves once by 10 BU or 50 with Shift (%s)", (arrow, shift, x, y) => {
  const { key, send } = setup();
  key(arrow, shift, true);
  expect(send).not.toHaveBeenCalled();
  key(arrow, shift);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ kind: "board-character:move", boardCharacterId: "c",
    position: {x, y}, expectedRoomRevision: 7, expectedPositionRevision: 2 });
});

it("restores the original position on a rejected move and accepts a new key press", async () => {
  const { token, send, key } = setup();
  send.mockRejectedValueOnce(new Error("REVISION_CONFLICT"));
  key("ArrowDown", true);
  expect(token.style.top).toBe("250px");
  await vi.waitFor(() => expect(token.style.top).toBe("200px"));
  key("ArrowUp");
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].position).toEqual({x:250, y:190});
});

it("keeps a read-only token stationary", () => {
  const { key, send, token } = setup(undefined, false);
  key("ArrowLeft", true);
  expect(token.style.left).toBe("250px");
  expect(send).not.toHaveBeenCalled();
});

it("returns to the original position when pointer capture is lost, without saving", () => {
  const { pointer, token, key, send } = setup();
  pointer("down", 400, 450);
  pointer("move", 500, 550);
  expect(token.style.left).toBe("300px");
  token.dispatchEvent(new MouseEvent("lostpointercapture"));
  pointer("up", 500, 550);
  expect(token.style.left).toBe("250px");
  expect(send).not.toHaveBeenCalled();
  key("ArrowDown");
  expect(send.mock.calls[0][0].position).toEqual({x:250, y:210});
});
