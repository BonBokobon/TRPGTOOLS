import {
  MAX_ZOOM, MIN_ZOOM, clampCrop, cropRect, croppedName, initialCrop, outputSize, outputType, panBy, viewSize,
  type CropState, type Size,
} from "./crop-math";

export interface Cropper {
  /** 枠（ドラッグで位置、拡大スライダーで大きさ）。 */
  element: HTMLElement;
  /** 今の範囲で切り抜いたファイルを作る。 */
  toFile(): Promise<File>;
  destroy(): void;
}

/** 読み込めない画像は reject する。 */
function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => (image.naturalWidth && image.naturalHeight ? resolve(image) : reject(new Error("empty")));
    image.onerror = () => reject(new Error("decode"));
    image.src = url;
  });
}

/**
 * アップロード前の切り抜き。aspect は枠の 幅/高さ（立ち絵は 1/2）。
 * 枠をドラッグして位置、スライダー・ホイール・＋−で大きさ、矢印キーでも動かせる。
 */
export async function createCropper(file: File, aspect: number): Promise<Cropper> {
  const url = URL.createObjectURL(file);
  let image: HTMLImageElement;
  try {
    image = await loadImage(url);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  const size: Size = { width: image.naturalWidth, height: image.naturalHeight };
  let state: CropState = initialCrop(size, aspect);

  image.alt = "";
  image.draggable = false;
  image.className = "ip-crop-image";
  const frame = document.createElement("div");
  frame.className = "ip-crop-frame";
  frame.style.aspectRatio = String(aspect);
  frame.tabIndex = 0;
  frame.setAttribute("role", "img");
  frame.setAttribute("aria-label", "切り抜く範囲。ドラッグか矢印キーで位置を動かします");
  // append は使わない（workers-types の Element と型が衝突する）
  frame.appendChild(image);

  const zoom = document.createElement("input");
  zoom.type = "range";
  zoom.min = String(MIN_ZOOM);
  zoom.max = String(MAX_ZOOM);
  zoom.step = "0.01";
  zoom.className = "ip-crop-zoom";
  zoom.setAttribute("aria-label", "拡大");
  const smaller = document.createElement("button");
  const larger = document.createElement("button");
  for (const [b, label, text] of [[smaller, "縮小", "−"], [larger, "拡大", "＋"]] as const) {
    b.type = "button"; b.textContent = text; b.setAttribute("aria-label", label);
  }
  const zoomRow = document.createElement("div");
  zoomRow.className = "ip-crop-zoom-row";
  for (const child of [smaller, zoom, larger]) zoomRow.appendChild(child);

  const element = document.createElement("div");
  element.className = "ip-crop";
  element.appendChild(frame);
  element.appendChild(zoomRow);

  function layout() {
    const width = frame.clientWidth;
    if (!width) return;
    const view = viewSize(size, aspect, state.zoom);
    const scale = width / view.width;
    const left = width / 2 - state.cx * scale;
    const top = (width / aspect) / 2 - state.cy * scale;
    image.style.width = `${size.width * scale}px`;
    image.style.height = `${size.height * scale}px`;
    image.style.transform = `translate(${left}px, ${top}px)`;
    zoom.value = String(state.zoom);
  }
  /** 拡大は枠の中心を保ったまま行う。 */
  const setZoom = (value: number) => { state = clampCrop(size, aspect, { ...state, zoom: value }); layout(); };
  const pan = (dx: number, dy: number) => { state = panBy(size, aspect, state, frame.clientWidth || 1, dx, dy); layout(); };

  zoom.oninput = () => setZoom(Number(zoom.value));
  smaller.onclick = () => setZoom(state.zoom - 0.25);
  larger.onclick = () => setZoom(state.zoom + 0.25);
  frame.addEventListener("wheel", (event) => { event.preventDefault(); setZoom(state.zoom * (event.deltaY > 0 ? 0.92 : 1.08)); }, { passive: false });
  frame.onkeydown = (event) => {
    const step = event.shiftKey ? 40 : 8;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[event.key]) { event.preventDefault(); pan(...moves[event.key]!); }
    else if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(state.zoom + 0.25); }
    else if (event.key === "-") { event.preventDefault(); setZoom(state.zoom - 0.25); }
  };

  // ドラッグ（指2本ならつまんで拡大）
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; zoom: number } | null = null;
  const distance = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a!.x - b!.x, a!.y - b!.y); };
  frame.onpointerdown = (event) => {
    frame.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinch = pointers.size === 2 ? { distance: distance(), zoom: state.zoom } : null;
    frame.classList.add("ip-crop-dragging");
  };
  frame.onpointermove = (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size === 2) return setZoom(pinch.zoom * (distance() / (pinch.distance || 1)));
    if (pointers.size === 1) pan(event.clientX - last.x, event.clientY - last.y);
  };
  const release = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    pinch = null;
    if (!pointers.size) frame.classList.remove("ip-crop-dragging");
  };
  frame.onpointerup = release;
  frame.onpointercancel = release;

  const observer = new ResizeObserver(layout);
  observer.observe(frame);
  layout();

  return {
    element,
    async toFile() {
      const rect = cropRect(size, aspect, state);
      const out = outputSize(rect);
      const canvas = document.createElement("canvas");
      canvas.width = out.width;
      canvas.height = out.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, out.width, out.height);
      const type = outputType(file.type);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
      if (!blob) throw new Error("encode");
      // WebP を書き出せないブラウザでは PNG になるので、実際の形式で名前を付ける。
      return new File([blob], croppedName(file.name, blob.type), { type: blob.type });
    },
    destroy() {
      observer.disconnect();
      URL.revokeObjectURL(url);
    },
  };
}
