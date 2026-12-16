/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

/** The runtime of a canvas frame as one script (vite.config.ts, `canvasFrame`). */
declare module "virtual:canvas-frame" {
  const code: string;
  export default code;
}
