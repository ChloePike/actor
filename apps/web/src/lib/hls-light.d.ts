// hls.js ships typings for its full build only; the light build exposes the same API.
declare module "hls.js/light" {
  export * from "hls.js";
  export { default } from "hls.js";
}
