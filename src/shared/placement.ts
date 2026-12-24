export interface BoardPlacement {
  position: { x: number; y: number };
  zIndex: number;
  positionRevision: number;
}

export interface BoardMove {
  kind: "board-character:move";
  boardCharacterId: string;
  position?: BoardPlacement["position"];
  zIndex?: number;
  expectedRoomRevision: number;
  expectedPositionRevision: number;
}

export const roundBU = (value: number) => Math.round(value * 1000) / 1000;

export function nextPlacement(before: BoardPlacement, move: BoardMove): BoardPlacement | null {
  if (Object.keys(move).some(key => !["kind","boardCharacterId","position","zIndex","expectedRoomRevision","expectedPositionRevision"].includes(key))
    || (!("position" in move) && !("zIndex" in move))
    || ("zIndex" in move && !Number.isSafeInteger(move.zIndex))) return null;
  let position = before.position;
  if ("position" in move) {
    const p = move.position;
    if (!p || Object.keys(p).length !== 2 || ![p.x,p.y].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000)) return null;
    position = { x: roundBU(p.x), y: roundBU(p.y) };
  }
  const zIndex = move.zIndex ?? before.zIndex;
  if (zIndex === before.zIndex && position.x === before.position.x && position.y === before.position.y) return before;
  return { position, zIndex, positionRevision: before.positionRevision + 1 };
}
