// ダイスの音のボタンの絵（夏目 12-22。もらった素材は sound-icons/ の2枚）。
// 色を CSS で変えられるよう、同じ形を SVG のまま書き込む。サイコロは白、スピーカーはオンのときアクセントカラー（夏目 12-22）、オフのときは白。
// スピーカーの下の黒い丸は、サイコロの線を切り抜くためのもの。ボタンの地の色で塗る。
const NS = "http://www.w3.org/2000/svg";
const HEX = "M24.5 1.1547C25.7376 0.440169 27.2624 0.440169 28.5 1.1547L47.4497 12.0953C48.6873 12.8098 49.4497 14.1303 49.4497 15.5594V37.4406C49.4497 38.8697 48.6873 40.1902 47.4497 40.9047L28.5 51.8453C27.2624 52.5598 25.7376 52.5598 24.5 51.8453L5.55033 40.9047C4.31272 40.1902 3.55033 38.8697 3.55033 37.4406V15.5594C3.55033 14.1303 4.31272 12.8098 5.55033 12.0953L24.5 1.1547Z";
const SPEAKER = "M45 49.4494C45 50.2627 44.0806 50.7359 43.4188 50.2631L36.7051 45.4675C36.5355 45.3464 36.3323 45.2812 36.1239 45.2812H35C34.4477 45.2812 34 44.8335 34 44.2812V40.1699C34 39.6176 34.4477 39.1699 35 39.1699H36.1239C36.3323 39.1699 36.5355 39.1048 36.7051 38.9836L43.4188 34.1881C44.0806 33.7153 45 34.1884 45 35.0018V49.4494Z";
let seq = 0;
/** スピーカーの部分（黒い丸ごと）を丸の中心から 1.5 倍に（夏目 12-22）。サイコロの大きさは変えない。 */
export const SPEAKER_SCALE = 1.5;
/** 大きくしたスピーカーがはみ出さないよう、素材の枠（57×55）を右と下に広げた枠。 */
export const SOUND_VIEWBOX = { width: 43.5 + 13 * SPEAKER_SCALE, height: 42 + 13 * SPEAKER_SCALE };

/** 素材と同じ形の SVG の中身。on はスピーカーから音の波、off はバツ。 */
export function soundIconMarkup(on: boolean): string {
  // 素材では線の内側だけを描くためにマスクを使っている（太さ 6 の線を形の内側で切る）。id は描くたびに変える。
  const mask = `bd-sound-mask-${++seq}`;
  const tail = on
    ? `<path class="bd-sound-wave" d="M47 40C47.5978 40.3992 48 41.1454 48 42C48 42.8546 47.5978 43.6008 47 44" stroke-linecap="round"/>
<path class="bd-sound-wave" d="M48 37C49.7934 37.998 51 39.8635 51 42C51 44.1365 49.7934 46.002 48 47" stroke-linecap="round"/>`
    : `<rect class="bd-sound-x" x="51.825" y="39" width="1.17684" height="8.23787" rx="0.58842" transform="rotate(45 51.825 39)"/>
<rect class="bd-sound-x" x="52.6572" y="44.8252" width="1.17684" height="8.23787" rx="0.58842" transform="rotate(135 52.6572 44.8252)"/>`;
  return `<mask id="${mask}" fill="white"><path d="${HEX}"/></mask>
<path class="bd-sound-die" d="${HEX}" stroke-width="6" fill="none" mask="url(#${mask})"/>
<path class="bd-sound-die" d="M47 15.375L28.5207 26.1921C27.2726 26.9227 25.7274 26.9227 24.4793 26.1921L6 15.375" stroke-width="3" stroke-linecap="round" fill="none"/>
<line class="bd-sound-die" x1="26.5" y1="27" x2="26.5" y2="52" stroke-width="3"/>
<ellipse class="bd-sound-pip" cx="26.5" cy="13" rx="3.5" ry="2"/>
<g transform="translate(43.5 42) scale(${SPEAKER_SCALE}) translate(-43.5 -42)">
<circle class="bd-sound-cut" cx="43.5" cy="42" r="13"/>
<path class="bd-sound-speaker" d="${SPEAKER}"/>
${tail}
</g>`;
}

export function soundIcon(on: boolean): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${SOUND_VIEWBOX.width} ${SOUND_VIEWBOX.height}`);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", on ? "bd-sound-icon bd-sound-on" : "bd-sound-icon");
  svg.innerHTML = soundIconMarkup(on);
  return svg;
}
