/// <reference types="@cloudflare/workers-types" />
import type { Env as AuthEnv } from "./auth";
declare global {
  interface Env extends AuthEnv {}
}
export {};


declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
