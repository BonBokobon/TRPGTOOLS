// 盤面で「？？？」（secretPresentation が anonymous）のキャラを、作成者以外に見せるカード（夏目さんの指定 2026-12-15・閑さん承認、SPEC 3.6）。
// 立ち絵・名前・イメージカラーは使わず、Figma の「Character Card」（CHEESE NAN CHARACTERS CARD）の画像だけを出す。
// サーバーは作成者以外にこれらを送らない（room-protocol の presentCharacter）。盤面の画面（TASKS 2-5）でこの部品を使う。
import { h } from "./dom";

export function secretCard(): HTMLElement {
  const plate = h("span", { className: "cl-plate cl-plate-secret" },
    h("span", { className: "ce-visually-hidden", textContent: "？？？" }));
  return plate;
}
