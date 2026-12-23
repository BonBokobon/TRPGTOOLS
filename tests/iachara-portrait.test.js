import { buildSync } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("extracts a unique portrait in workerd without credentials, redirects or retries", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const calls = [];
  const script = buildSync({
    stdin: { contents: `
      import { readIacharaPortrait } from "./src/worker/iachara-portrait";
      export default { async fetch(req) {
        return Response.json(await readIacharaPortrait(await req.text(), "https://iachara.com/view/123"));
      } };`, resolveDir: process.cwd() },
    bundle: true, write: false, format: "esm", target: "es2022",
  }).outputFiles[0].text;
  const mf = new Miniflare({
    modules: true, script, compatibilityDate: "2025-01-01",
    outboundService(req) {
      calls.push([req.url, req.headers.get("cookie"), req.headers.get("authorization")]);
      if (req.url.endsWith("/redirect.png")) return Response.redirect("https://example.test/no.png");
      return new Response(req.url.endsWith("/bad.png") ? "invalid" : Buffer.from(png, "base64"), { headers: { "Content-Type": "image/png" } });
    },
  });
  const read = async body => (await mf.dispatchFetch("https://local.test/", { method: "POST", body })).json();
  const img = src => `<img alt="立ち絵" src="${src}">`;
  try {
    for (const src of ["//example.test/a.png", "http://iachara.com/a.png", "https://user@iachara.com/a.png", "/a.svg", "/a.png?token=x"]) {
      expect(await read(img(src))).toBeNull();
    }
    expect(await read(img("/a.png") + img("/b.png"))).toBeNull();
    expect(await read('<img src="/icon.png">')).toBeNull();
    const data = "data:image/png;base64," + png;
    expect(await read(img(data))).toBe(data);
    expect(calls).toHaveLength(0);
    expect(await read(img("/portrait.png"))).toBe(data);
    expect(calls).toEqual([["https://iachara.com/portrait.png", null, null]]);
    expect(await read(img("/redirect.png"))).toBeNull();
    expect(await read(img("/bad.png"))).toBeNull();
    expect(calls).toHaveLength(3);
  } finally { await mf.dispose(); }
});
