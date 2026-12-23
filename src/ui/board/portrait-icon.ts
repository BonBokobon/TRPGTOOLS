// 立ち絵の表示・非表示のボタンの絵（夏目 12-22。もらった素材は portrait-icons/ の2枚）。ダイスの音のボタンと同じ仕様:
// 絵だけのボタンで、オンのとき人の形をアクセントカラーにする（素材では濃いグレー）。オフは素材どおり薄いグレーに白の斜線。
// 色を CSS で変えられるよう、同じ形を SVG のまま書き込む。
// 背面の四角は塗りではなく枠線にする（夏目 12-22「サイコロくらいの線幅で」: 表示の大きさでおよそ 1.4px）。
// 顔や体の白い部分は、背面が透けるのでボタンの地の色で切り抜く。
// オフの斜線は素材（幅 3.2）より少し太く（夏目 12-22）。同じ色の線で囲んで、真ん中を変えずに両側へ 0.5 ずつ広げ、幅およそ 4.2。
const NS = "http://www.w3.org/2000/svg";
let seq = 0;

export function portraitIconMarkup(on: boolean): string {
  const clip = `bd-portrait-clip-${++seq}`;
  return `<g clip-path="url(#${clip})">
<rect class="bd-portrait-frame" x="1.1" y="1.1" width="29.8" height="39.8" stroke-width="2.2" fill="none"/>
<path class="bd-portrait-figure" d="M23.9949 8.18536C23.9777 8.07516 24.0475 7.97005 24.1558 7.94323C25.5122 7.60726 26.9085 8.32393 27.4263 9.62189L30.5534 17.4602L25.7215 19.2172L23.9949 8.18536Z"/>
<ellipse class="bd-portrait-figure" cx="16" cy="12.5" rx="8" ry="7.5"/>
<path class="bd-portrait-figure" d="M5.69668 24.6014C5.86827 22.8419 7.34739 21.5 9.11525 21.5H15.731H22.276C24.0734 21.5 25.5668 22.8856 25.7012 24.678L27 42H4L5.69668 24.6014Z"/>
<path class="bd-portrait-cut" d="M9.65772 29.6598C9.91838 27.9872 11.3588 26.7539 13.0515 26.7539H18.4107C20.1035 26.7539 21.5439 27.9872 21.8046 29.6598L22.0419 31.1828C22.3454 33.1304 20.9512 34.9334 18.9899 35.1295L16.8761 35.3409H14.5862L12.4724 35.1295C10.5111 34.9334 9.11684 33.1304 9.42036 31.1828L9.65772 29.6598Z"/>
<path class="bd-portrait-cut" d="M8.78181 37.6403C9.01839 36.2523 10.0781 35.1493 11.4555 34.8573L14.812 34.1458C15.266 34.0496 15.7347 34.0464 16.1899 34.1363L19.9659 34.8822C21.3642 35.1585 22.4466 36.2696 22.6861 37.6747L23.1217 40.2302C23.4581 42.2037 22.0422 44.0455 20.0485 44.2278L17.0668 44.5004H14.3953L11.4136 44.2278C9.41988 44.0455 8.00396 42.2037 8.34036 40.2302L8.78181 37.6403Z"/>
<circle class="bd-portrait-cut" cx="19.7384" cy="27.3258" r="1.71739"/>
<circle class="bd-portrait-cut" cx="11.7237" cy="27.3258" r="1.71739"/>
${on ? "" : `<rect class="bd-portrait-slash" stroke-width="1" x="32.6987" y="-2.91211" width="3.21089" height="57.006" transform="rotate(37.7902 32.6987 -2.91211)"/>`}
</g>
<defs><clipPath id="${clip}"><rect width="32" height="42"/></clipPath></defs>`;
}

export function portraitIcon(on: boolean): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 32 42");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", on ? "bd-portrait-icon bd-portrait-on" : "bd-portrait-icon");
  svg.innerHTML = portraitIconMarkup(on);
  return svg;
}
