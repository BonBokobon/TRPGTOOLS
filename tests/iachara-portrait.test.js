import { buildSync } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("selects the first CDN image or a unique legacy portrait without credentials, redirects or retries", async () => {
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
      if (req.url.endsWith("/oversize.png")) return new Response("x", { headers: { "content-type": "image/png", "content-length": "10000001" } });
      if (req.url.endsWith("/wrong.jpg")) return new Response(Buffer.from(png, "base64"), { headers: { "content-type": "image/jpeg" } });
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
    const cdn = "https://image.iaproject.app";
    calls.length = 0;
    for (const src of [
      "http://image.iaproject.app/a.png", cdn + ".example.test/a.png", cdn + "@example.test/a.png",
      "https://user@image.iaproject.app/a.png", cdn + ":8080/a.png", cdn + "/a.png?key=x",
      cdn + "/a.png#x", cdn + "/a.svg", cdn + "/", cdn + "/a.png?", cdn + "/a.png#",
    ]) expect(await read(img(src))).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await read(img(cdn + "/portrait.png"))).toBe(data);
    expect(calls).toEqual([[cdn + "/portrait.png", null, null]]);
    for (const file of ["redirect.png", "bad.png", "wrong.jpg", "oversize.png"]) {
      expect(await read(img(cdn + "/" + file))).toBeNull();
    }
    expect(calls).toHaveLength(5);
    const later = img(cdn + "/second.png");
    calls.length = 0;
    expect(await read('<img src="/icon.png"><img src="https://image.iaproject.app.example.test/fake.png">' +
      '<img alt="自由な画像名" src="//image.iaproject.app/images/first_1">' + later)).toBe(data);
    expect(calls).toEqual([[cdn + "/images/first_1", null, null]]);
    calls.length = 0;
    expect(await read(img(cdn + "/first.png?token=x") + later)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(await read('<img src="' + cdn + '/bad.png">' + later)).toBeNull();
    expect(calls).toEqual([[cdn + "/bad.png", null, null]]);
  } finally { await mf.dispose(); }
});
