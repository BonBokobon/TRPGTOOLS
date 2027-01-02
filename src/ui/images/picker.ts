import { ImageOptimizationError, imageOptimizationErrorCode } from "../../shared/image-optimization-error";
import { needsCompression } from "../../shared/image-limits";
import { ApiFailure, type Api, type AssetMeta } from "./api";
import {
  formatBytes, optimizeFailureText, precheck, readPngDimensions, serverMessage, type RejectReason,
} from "./logic";
import { optimizeWithinLimit } from "./flow";
import type { Lock } from "./lock";
import { optimizeInWorker } from "./optimize-client";
import { createCropper, type Cropper } from "./crop";
import type { UrlCache } from "./url-cache";

export interface PickerOptions {
  api: Pick<Api, "list" | "upload" | "remove">;
  urls: UrlCache;
  /** 立ち絵の保存と削除が共有する排他。 */
  lock: Lock;
  /** 対象キャラがあり、保存できる状態か。 */
  canSelect?(): boolean;
  /** 「この画像を立ち絵にする」。portraitAssetId の更新は呼び出し側が行う。
   *  渡さないと選ぶボタンを出さない（画像ライブラリの画面は整理だけ。立ち絵はキャラ編集で付ける・夏目さんの指定）。 */
  onSelect?(asset: AssetMeta): void;
  selectLabel?: string;
  timeoutMs?: number;
  /** 指定すると、追加する前にこの縦横比（幅/高さ）で切り抜く工程を挟む（立ち絵は 1/2・夏目さんの指定）。 */
  cropAspect?: number;
  /** false にすると「削除」を出さない。選ぶだけの画面（背景・マップ・立ち絵を選ぶ）は削除を置かず、
   *  削除は画像ライブラリのページでだけできる（夏目 12-31）。既定は出す。 */
  allowRemove?: boolean;
  /** 観戦中は見るだけにする。追加・削除・選ぶボタンを出さない。 */
  readOnly?: boolean;
}

type Child = Node | string;
const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> & { role?: string } = {}, ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const element = Object.assign(document.createElement(tag), props);
  // append は使わない。workers-types の Element（HTMLRewriter 用）と型が衝突する。
  for (const child of children) element.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  return element;
};
const button = (label: string, onclick: () => void, primary = false) =>
  h("button", { type: "button", textContent: label, onclick, className: primary ? "ip-primary" : "" });

const REJECT_TEXT: Record<RejectReason, string> = {
  type: "PNG / JPEG / WebP / GIF の画像を選んでください。",
  empty: "中身が空のファイルです。",
  inputTooLarge: "選べるのは約26MBまでです。縮小して選び直してください。",
  dimensions: "画像が大きすぎます（長辺8192px・4000万画素まで）。",
};
export function createImagePicker(root: HTMLElement, options: PickerOptions): { destroy(): void; sync(): void } {
  const { api, lock, urls } = options;
  const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: true });
  const status = h("div", { className: "ip-status", role: "status", tabIndex: -1 });
  const grid = h("ul", { className: "ip-grid" });
  // 選んだ画像の詳細は、その画像と同じ行のすぐ下に出す（一覧のいちばん下だと、押しても何も起きないように見えるため）。
  const detail = h("li", { className: "ip-detail" });
  let assets: AssetMeta[] = [];
  let selected: string | null = null;
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let destroyed = false;
  let cropper: Cropper | null = null;
  const dropCropper = () => { cropper?.destroy(); cropper = null; };

  const choose = () => { input.value = ""; input.click(); };
  input.onchange = () => { const file = input.files?.[0]; input.value = ""; if (file) void start(file); };

  const drop = h("div", { className: "ip-drop" },
    "画像をここにドロップ", button("ファイルを選ぶ", choose, true),
    h("small", { textContent: "PNG・JPEG・WebP・GIF（大きい画像は自動で軽くします）" }));
  drop.ondragover = (event) => { event.preventDefault(); };
  drop.ondrop = (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file && !abort && !options.readOnly) void start(file);
  };
  root.classList.add("ip");
  if (options.readOnly) drop.replaceChildren("観戦中のため閲覧のみ");
  root.replaceChildren(drop, input, status, h("h2", { textContent: "自分の画像" }), grid);

  /** 状態表示を差し替える。busy の間は次のファイルを受け付けない。 */
  function show(state: string, ...children: Child[]) {
    clearInterval(timer);
    if (state !== "cropping") dropCropper();
    // 押したボタンが消える場合も、キーボードの位置を状態表示に残す。
    const hadFocus = status.contains(document.activeElement);
    status.dataset.state = state;
    status.replaceChildren(...children);
    const busy = state === "preparing" || state === "optimizing" || state === "uploading";
    drop.inert = busy;
    drop.classList.toggle("ip-busy", busy);
    if (hadFocus && state !== "idle") status.focus();
    else if (hadFocus) drop.querySelector("button")?.focus();
    sync();
  }
  function sync() {
    for (const element of Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-needs]"))) {
      element.disabled = element.dataset.needs === "select" ? !canSelect() : lock.busy;
    }
  }
  const canSelect = () => !!options.onSelect && (options.canSelect?.() ?? true);
  /** 選ぶ先がない画面（画像ライブラリ）では出さない。 */
  const selectButtons = (asset: AssetMeta): HTMLButtonElement[] => {
    const onSelect = options.onSelect;
    if (!onSelect) return [];
    const element = button(options.selectLabel ?? "この画像を立ち絵にする", () => { if (canSelect()) onSelect(asset); }, true);
    element.dataset.needs = "select";
    return [element];
  };
  const idle = () => show("idle");
  const title = (text: string, error = false) => h("strong", { textContent: text, className: error ? "ip-error" : "" });
  const actions = (...buttons: HTMLButtonElement[]) => h("div", { className: "ip-actions" }, ...buttons);
  const problem = (state: string, heading: string, body: string, ...buttons: HTMLButtonElement[]) =>
    show(state, title(heading, true), h("p", { textContent: body }), actions(...buttons));

  async function start(file: File, crop = options.cropAspect !== undefined) {
    const png = file.type === "image/png" ? await file.slice(0, 24).arrayBuffer().then(readPngDimensions, () => null) : null;
    const result = precheck(file, png);
    if (destroyed || abort) return;
    if (result.kind === "reject") {
      return problem("rejected", "この画像は追加できません",
        `${file.name}（${formatBytes(file.size)}${png ? `、${png.width}×${png.height}px` : ""}）：${REJECT_TEXT[result.reason]}`,
        button("選び直す", choose, true), button("閉じる", idle));
    }
    if (crop && options.cropAspect !== undefined) return cropStep(file, options.cropAspect);
    if (result.kind === "strip") return optimize(file);
    if (matchMedia("(pointer: coarse)").matches) {
      return show("confirm", title(`${file.name}（${formatBytes(file.size)}）を軽くします`),
        h("p", { textContent: file.type === "image/gif"
          ? "色がわずかに変わることがあります。透過と動きはそのままです。端末によって1分以上かかることがあります。"
          : "画質は変わりません。端末によって1分以上かかることがあります。" }),
        actions(button("軽くして追加", () => void optimize(file), true), button("小さい画像を選ぶ", choose), button("やめる", idle)));
    }
    return optimize(file);
  }

  /** 追加する前に切り抜く範囲を決める。切り抜いたファイルは、いつもの確認（大きさ・軽くする）を通して追加する。 */
  async function cropStep(file: File, aspect: number) {
    dropCropper();
    let next: Cropper;
    try {
      next = await createCropper(file, aspect);
    } catch {
      if (destroyed) return;
      return problem("rejected", "この画像を読み込めません", `${file.name}：ファイルが壊れているか、このブラウザでは開けない画像です。`,
        button("選び直す", choose, true), button("閉じる", idle));
    }
    if (destroyed) return next.destroy();
    cropper = next;
    const confirm = button("この範囲で追加", () => {
      confirm.disabled = true;
      void next.toFile().then(
        (cropped) => { if (!destroyed) void start(cropped, false); },
        () => { if (!destroyed) problem("rejected", "切り抜けませんでした", "画像が大きすぎるか、このブラウザでは書き出せません。切り抜かずに追加するか、小さい画像を選び直してください。",
          button("切り抜かずに追加", () => void start(file, false), true), button("選び直す", choose), button("閉じる", idle)); });
    }, true);
    show("cropping", title(`${file.name} の切り抜く範囲`),
      h("p", { className: "ip-crop-hint", textContent: "枠の中が立ち絵になります。ドラッグで位置を、下のつまみか＋−で大きさを変えられます。" }),
      next.element,
      ...(file.type === "image/gif" ? [h("p", { className: "ip-crop-hint", textContent: "GIF は切り抜くと動かない画像になります。" })] : []),
      actions(confirm, button("切り抜かずに追加", () => void start(file, false)), button("選び直す", choose), button("やめる", idle)));
  }

  async function optimize(file: File) {
    const controller = abort = new AbortController();
    if (!needsCompression(file)) {
      show("preparing");
    } else {
      const elapsed = h("span", { textContent: "経過 0:00" });
      elapsed.setAttribute("aria-hidden", "true"); // 毎秒読み上げられないようにする
      show("optimizing", title("画像を軽くしています…"), h("progress"),
        h("p", {}, elapsed, "　このタブを閉じないでください。"),
        actions(button("中止する", () => controller.abort())));
      const began = Date.now();
      timer = setInterval(() => {
        const seconds = Math.floor((Date.now() - began) / 1000);
        elapsed.textContent = `経過 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      }, 500);
    }
    try {
      const optimized = await optimizeWithinLimit(file, (input) => optimizeInWorker(input, controller.signal, options.timeoutMs));
      abort = null;
      if (destroyed) return;
      await upload(optimized, file.size);
    } catch (error) {
      abort = null;
      if (destroyed) return;
      if (controller.signal.aborted) return idle();
      const code = error instanceof ImageOptimizationError ? error.code : imageOptimizationErrorCode(error);
      const { heading, body, retry } = optimizeFailureText(code);
      problem("optimize-failed", heading, body, button("選び直す", choose, true),
        ...(retry ? [button("もう一度試す", () => void optimize(file))] : []), button("閉じる", idle));
      status.dataset.code = code;
    }
  }

  async function upload(file: File, originalSize: number) {
    const controller = abort = new AbortController();
    const shrunk = originalSize > file.size ? `${formatBytes(originalSize)} → ${formatBytes(file.size)} に軽くなりました` : formatBytes(file.size);
    show("uploading", title("アップロードしています…"), h("p", { textContent: shrunk }), h("progress"),
      actions(button("中止する", () => controller.abort())));
    try {
      const asset = await api.upload(file, controller.signal);
      abort = null;
      if (destroyed) return;
      selected = asset.id;
      await refresh();
      show("done", title("追加しました"), h("p", { textContent: `${asset.filename}　${formatBytes(asset.sizeBytes)}` }),
        actions(...selectButtons(asset), button("閉じる", idle)));
    } catch (error) {
      abort = null;
      if (destroyed) return;
      if (controller.signal.aborted) {
        // 中止前にサーバーへ届いていた場合は一覧に出る。
        await refresh();
        return show("cancelled", h("p", { textContent: "アップロードを中止しました。届いていた場合は一覧に表示されます。" }), actions(button("閉じる", idle)));
      }
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "アップロードに失敗しました。");
      // 再送は、軽くしたあとのファイルをそのまま使う。
      problem("upload-failed", "追加できませんでした", serverMessage(failure.code, failure.message),
        button("再送", () => void upload(file, originalSize), true), button("選び直す", choose), button("閉じる", idle));
    }
  }

  const load = (image: HTMLImageElement, id: string) =>
    void urls.get(id).then((url) => { image.src = url; }, () => { image.alt = "読み込めません"; });
  // 1枚が最大10MBなので、見える位置に来たサムネイルだけ取得する。
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target as HTMLImageElement;
      observer.unobserve(image);
      load(image, image.dataset.id!);
    }
  });

  function draw() {
    observer.disconnect();
    grid.replaceChildren(...assets.map((asset) => {
      const image = h("img", { alt: "" });
      image.dataset.id = asset.id;
      observer.observe(image);
      const item = h("button", { type: "button", className: "ip-item", onclick: () => select(asset.id) },
        image, h("span", { textContent: asset.filename }), h("small", { textContent: formatBytes(asset.sizeBytes) }));
      item.dataset.asset = asset.id;
      item.setAttribute("aria-pressed", String(asset.id === selected));
      return h("li", {}, item);
    }));
    if (!assets.length) grid.replaceChildren(h("li", { className: "ip-empty", textContent: "まだ画像がありません。" }));
    drawDetail();
  }

  /** 詳細を、選んだ画像と同じ行の最後の画像の後ろに置く。 */
  function placeDetail(scroll: boolean) {
    detail.parentNode?.removeChild(detail);
    const items = Array.from(grid.children).filter((li): li is HTMLLIElement => li !== detail && !!li.querySelector(".ip-item"));
    const index = items.findIndex((li) => li.querySelector<HTMLElement>(".ip-item")?.dataset.asset === selected);
    if (index < 0 || !detail.childNodes.length) return;
    let last = index;
    while (last + 1 < items.length && items[last + 1].offsetTop === items[index].offsetTop) last++;
    grid.insertBefore(detail, items[last].nextSibling);
    if (scroll) detail.scrollIntoView?.({ block: "nearest" });
  }
  const onResize = () => placeDetail(false);
  window.addEventListener("resize", onResize);

  /** 一覧は作り直さない（キーボードの位置を保つ）。 */
  function select(id: string) {
    selected = id;
    for (const item of Array.from(grid.querySelectorAll<HTMLButtonElement>(".ip-item"))) {
      item.setAttribute("aria-pressed", String(item.dataset.asset === id));
    }
    drawDetail();
  }

  function drawDetail() {
    const asset = assets.find((item) => item.id === selected);
    if (!asset) { detail.replaceChildren(); return placeDetail(false); }
    const preview = h("img", { alt: asset.filename });
    load(preview, asset.id);
    const note = h("p", { className: "ip-error", role: "alert" });
    let armed = false;
    const remove = button("削除", () => {
      if (lock.busy) return;
      if (!armed) { armed = true; remove.textContent = "もう一度押すと削除"; note.textContent = "元に戻せません。"; return; }
      void lock.run(async () => {
        note.textContent = "削除しています…";
        try {
          await api.remove(asset.id);
          await forget(asset.id);
        } catch (error) {
          const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "削除できませんでした。");
          const message = serverMessage(failure.code, failure.message);
          // すでに消えている場合は一覧を合わせる。
          if (failure.code === "ASSET_NOT_FOUND" || failure.code === "ASSET_STORAGE_CLEANUP_PENDING") {
            await forget(asset.id);
            show("done", h("p", { textContent: message }), actions(button("閉じる", idle)));
          } else {
            note.textContent = message;
            remove.textContent = "削除"; armed = false;
          }
        }
      });
    });
    remove.dataset.needs = "delete";
    const buttons = options.readOnly ? [] : options.allowRemove === false ? selectButtons(asset) : [...selectButtons(asset), remove];
    detail.replaceChildren(preview, h("p", { textContent: asset.filename }), actions(...buttons), note);
    placeDetail(true);
    sync();
  }

  async function forget(id: string) {
    urls.release(id);
    if (selected === id) selected = null;
    idle(); // 削除した画像の「立ち絵にする」を残さない
    await refresh();
    input.parentElement?.querySelector<HTMLButtonElement>(".ip-drop button")?.focus();
  }

  async function refresh() {
    try {
      assets = await api.list();
      if (destroyed) return;
      draw();
    } catch (error) {
      const failure = error as ApiFailure;
      grid.replaceChildren(h("li", { className: "ip-empty" },
        `一覧を読み込めません。${serverMessage(failure.code, failure.message)} `, button("読み直す", () => void refresh())));
    }
  }

  const unsubscribe = lock.subscribe(sync);
  idle();
  void refresh();
  return {
    sync,
    destroy() {
      destroyed = true;
      abort?.abort();
      dropCropper();
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      unsubscribe();
      urls.clear();
      root.replaceChildren();
    },
  };
}
