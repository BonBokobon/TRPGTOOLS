import { roundBU, type BoardMove, type BoardPlacement } from "../../shared/placement";

// BU の原点は .bd-world の中央に置いた .scene-stage の左上。
// 画面の拡大率やパンにかかわらず、40 BU の駒の外周まで盤面に収める。
const stageWidth = 1000;
const stageHeight = stageWidth * 9 / 16;
const radius = 20;
const minX = (stageWidth - 2400) / 2 + radius;
const minY = (stageHeight - 1600) / 2 + radius;

function onBoard({ x, y }: BoardPlacement["position"]) {
  return {
    x: Math.max(minX, Math.min(stageWidth - minX, roundBU(x))),
    y: Math.max(minY, Math.min(stageHeight - minY, roundBU(y))),
  };
}

export function tokenElement(face: HTMLElement, name: string, id: string, placement: BoardPlacement,
  editable: boolean, revision: () => number, send: (event: BoardMove) => Promise<void>, failed: () => void) {
  const token: HTMLElement = document.createElement(editable ? "button" : "div");
  token.className = "bd-token";
  token.title = name;
  token.dataset.id = id;
  token.style.zIndex = String(placement.zIndex);
  token.appendChild(face);
  // 旧座標は書き換えず、表示位置を次の操作の起点にする。
  const origin = onBoard(placement.position);
  function draw(p: typeof origin) {
    token.style.left = p.x + "px";
    token.style.top = p.y + "px";
  }
  draw(origin);
  if (!editable) return token;
  token.setAttribute("type","button");
  token.setAttribute("aria-label",name+"の駒（ドラッグまたは矢印キーで移動、Shiftと矢印キーで大きく移動）");
  let pending = false;
  let drag: { pointer: number; x: number; y: number; revision: number } | undefined;
  function commit(position: typeof origin, expectedRoomRevision: number) {
    if (pending || (position.x === origin.x && position.y === origin.y)) return;
    pending = true;
    draw(position);
    send({kind:"board-character:move",boardCharacterId:id,position,expectedRoomRevision,
      expectedPositionRevision:placement.positionRevision}).catch(() => {
      draw(origin);
      failed();
    }).finally(() => { pending = false; });
  }
  const point = (e: PointerEvent) => {
    const rect = token.parentElement!.getBoundingClientRect();
    const scale = rect.width / stageWidth || 1;
    return { x: (e.clientX - rect.left)/scale, y: (e.clientY - rect.top)/scale };
  };
  token.addEventListener("pointerdown", (e: PointerEvent) => {
    if (pending || drag || e.button !== 0 || e.isPrimary === false) return;
    e.stopPropagation();
    e.preventDefault();
    token.setPointerCapture?.(e.pointerId);
    drag = { ...point(e), pointer:e.pointerId, revision:revision() };
  });
  const move = (e: PointerEvent) => {
    if (!drag || drag.pointer !== e.pointerId || !token.isConnected) return;
    const p = point(e);
    const position = onBoard({ x: origin.x + p.x - drag.x, y: origin.y + p.y - drag.y });
    if (e.type === "pointermove") draw(position);
    else {
      const start = drag.revision;
      drag = undefined;
      commit(position,start);
      if (!pending) draw(origin);
    }
  };
  token.addEventListener("pointermove",move);
  token.addEventListener("pointerup",move);
  const cancel = (e: PointerEvent) => {
    if (drag?.pointer === e.pointerId) { drag = undefined; draw(origin); }
  };
  token.addEventListener("pointercancel",cancel);
  token.addEventListener("lostpointercapture",cancel);
  token.onkeydown = e => {
    const step = e.shiftKey ? 50 : 10;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    if (!drag && !e.repeat) commit(onBoard({ x: origin.x + dx, y: origin.y + dy }), revision());
  };
  return token;
}
