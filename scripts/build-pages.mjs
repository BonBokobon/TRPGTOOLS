import { cp, mkdir, rm } from "node:fs/promises";

const output = new URL("../dist/", import.meta.url);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(new URL("../index.html", import.meta.url), new URL("index.html", output));
await cp(new URL("../qa.html", import.meta.url), new URL("qa.html", output));
console.log("Pages output prepared in dist/ (index.html and qa.html).");
