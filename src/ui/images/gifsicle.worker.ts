// Classic worker. The upstream UMD script and WASM are copied unmodified.
// No application objects or filenames cross this boundary.
declare function importScripts(url: string): void;
declare function createGifsicle(): Promise<{
  FS: { writeFile(path: string, bytes: Uint8Array): void; readFile(path: string): Uint8Array<ArrayBuffer> };
  _malloc(length: number): number;
  _free(pointer: number): void;
  setValue(pointer: number, value: number, type: "i32"): void;
  stringToNewUTF8(value: string): number;
  _run_gifsicle(count: number, args: number): number;
}>;

const gifScope = self as unknown as {
  onmessage: (event: MessageEvent<ArrayBuffer>) => void;
  postMessage(bytes: ArrayBuffer, transfer: ArrayBuffer[]): void;
};

gifScope.onmessage = async ({ data }) => {
  try {
    importScripts("./gifsicle.js");
    const mod = await createGifsicle();
    mod.FS.writeFile("/in.gif", new Uint8Array(data));
    const args = ["gifsicle", "-O3", "--lossy=40", "-o", "/out.gif", "/in.gif"];
    const argv = mod._malloc((args.length + 1) * 4);
    const strings = args.map(arg => mod.stringToNewUTF8(arg));
    try {
      [...strings, 0].forEach((ptr, i) => mod.setValue(argv + 4 * i, ptr, "i32"));
      if (mod._run_gifsicle(args.length, argv) !== 0) throw new Error("Gifsicle failed");
      const bytes = mod.FS.readFile("/out.gif").slice().buffer;
      gifScope.postMessage(bytes, [bytes]);
    } finally {
      strings.forEach(ptr => mod._free(ptr));
      mod._free(argv);
    }
  } catch {
    gifScope.postMessage(new ArrayBuffer(0), []);
  }
};
