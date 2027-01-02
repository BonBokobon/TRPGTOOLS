import { checkedImageType, MAX_BYTES, readBoundedBody } from "./assets";

const IMAGE_HOST = "image.iaproject.app";

function imageUrl(src: string, page: string): URL | null {
  if (src.length > 2048 || /[?#\\\u0000-\u001f]/.test(src)) return null;
  let url: URL;
  try { url = new URL(src, page); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const cdn = url.hostname === IMAGE_HOST;
  if (!cdn && !["iachara.com", "www.iachara.com"].includes(url.hostname)) return null;
  const file = url.pathname.split("/").pop();
  if (!file) return null;
  const imageFile = /\.(png|jpe?g|gif|webp)$/i.test(file);
  if (!imageFile && !(cdn && /^[a-z0-9_-]+$/i.test(file))) return null;
  return url;
}

// CDN alt text is user-defined. Pick in DOM order before validating the URL:
// a rejected first image must never silently select a different one.
async function portraitSource(html: string, page: string) {
  let firstImage: string | undefined;
  const sources = new Set<string>();
  const response = new HTMLRewriter().on("img", {
    element(el) {
      if (firstImage) return;
      const src = el.getAttribute("src")?.trim();
      if (!src) return;
      if (!/^data:/i.test(src)) {
        try {
          if (new URL(src, page).hostname === IMAGE_HOST) {
            firstImage = src;
            return;
          }
        } catch { /* An invalid URL cannot identify a CDN image. */ }
      }
      // Legacy markup and embedded portraits still require an unambiguous hint.
      const hint = ["alt", "id", "class", "data-testid"].map(k => el.getAttribute(k) ?? "").join(" ");
      if (!/(?:^|\s)(?:立ち絵|(?:character[-_])?(?:portrait|standing[-_]?image|character[-_]?image))(?:\s|$)/i.test(hint)) return;
      if (sources.size < 2) sources.add(src);
    },
  }).transform(new Response(html, { headers: { "Content-Type": "text/html; charset=UTF-8" } }));
  await response.body!.pipeTo(new WritableStream({ write() {} }));
  return firstImage ?? (sources.size === 1 ? [...sources][0] : null);
}

function encode(bytes: Uint8Array, declaredType: string) {
  const type = checkedImageType(bytes);
  if (!type || type !== declaredType) return null;
  const parts: string[] = [];
  // All non-final chunks must contain a multiple of three bytes.
  for (let i = 0; i < bytes.length; i += 12288) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  }
  return "data:" + type + ";base64," + parts.join("");
}

export async function readIacharaPortrait(html: string, page: string): Promise<string | null> {
  try {
    const src = await portraitSource(html, page);
    if (!src) return null;
    if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src)) {
      const binary = atob(src.slice(src.indexOf(",") + 1));
      return encode(Uint8Array.from(binary, c => c.charCodeAt(0)), src.slice(5, src.indexOf(";")).toLowerCase());
    }
    const url = imageUrl(src, page);
    if (!url) return null;
    // Never forward credentials, follow redirects or retry with another candidate.
    const response = await fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(12000) });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (response.status !== 200 || Number(response.headers.get("content-length")) > MAX_BYTES ||
        !type || !/^image\/(png|jpeg|gif|webp)$/.test(type)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readBoundedBody(response, MAX_BYTES);
    return bytes ? encode(bytes, type) : null;
  } catch { return null; }
}
