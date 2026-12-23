import { checkedImageType, MAX_BYTES, readBoundedBody } from "./assets";

// Do not guess from the first image (icons, banners, etc.). Ambiguous sheets need manual selection.
async function portraitSource(html: string) {
  const sources = new Set<string>();
  const response = new HTMLRewriter().on("img", {
    element(el) {
      const hint = ["alt", "id", "class", "data-testid"].map(k => el.getAttribute(k) ?? "").join(" ");
      if (!/(?:^|\s)(?:立ち絵|(?:character[-_])?(?:portrait|standing[-_]?image|character[-_]?image))(?:\s|$)/i.test(hint)) return;
      const src = el.getAttribute("src")?.trim();
      if (src && sources.size < 2) sources.add(src);
    },
  }).transform(new Response(html, { headers: { "Content-Type": "text/html; charset=UTF-8" } }));
  await response.body!.pipeTo(new WritableStream({ write() {} }));
  return sources.size === 1 ? [...sources][0] : null;
}

function encode(bytes: Uint8Array) {
  const type = checkedImageType(bytes);
  if (!type) return null;
  const parts: string[] = [];
  // All non-final chunks must contain a multiple of three bytes.
  for (let i = 0; i < bytes.length; i += 12288) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  }
  return "data:" + type + ";base64," + parts.join("");
}

export async function readIacharaPortrait(html: string, page: string): Promise<string | null> {
  try {
    const src = await portraitSource(html);
    if (!src) return null;
    if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src)) {
      const binary = atob(src.slice(src.indexOf(",") + 1));
      return encode(Uint8Array.from(binary, c => c.charCodeAt(0)));
    }
    if (src.length > 2048) return null;
    const url = new URL(src, page);
    if (url.protocol !== "https:" || !["iachara.com", "www.iachara.com"].includes(url.hostname) ||
        url.port || url.username || url.password || url.hash || url.search ||
        !/\.(png|jpe?g|gif|webp)$/i.test(url.pathname)) return null;
    // No forwarded headers, external hosts, redirects, retries or storage of the source URL.
    const response = await fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(12000) });
    if (response.status !== 200 || Number(response.headers.get("content-length")) > MAX_BYTES ||
        !/^image\/(png|jpeg|gif|webp)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readBoundedBody(response, MAX_BYTES);
    return bytes ? encode(bytes) : null;
  } catch { return null; }
}
