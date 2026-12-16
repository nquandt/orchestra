import { readFileSync } from "node:fs";
import { build, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// The product version: the root package.json (a release tag v<version> names it).
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

// orchestra-control serves the built app under /app/. The dev server sends the API to a local orchestra-control
// (ORCHESTRA_API, default http://localhost:8090), so the browser sees one origin and needs no CORS.
const api = process.env.ORCHESTRA_API ?? "http://localhost:8090";

/**
 * `virtual:canvas-frame`: the runtime of an Overview canvas frame (src/canvas/frame/main.ts), built alone as one
 * minified script and given as a string. The host puts it inline in the `srcdoc` of each sandboxed frame
 * (src/canvas/protocol.ts): the frame has no network, so it cannot load a script file.
 */
function canvasFrame(): Plugin {
  const id = "virtual:canvas-frame";
  const resolved = `\0${id}`;
  const entry = fileURLToPath(new URL("./src/canvas/frame/main.ts", import.meta.url));
  return {
    name: "orchestra-canvas-frame",
    resolveId: (source) => (source === id ? resolved : null),
    async load(source) {
      if (source !== resolved) return null;
      const output = await build({
        configFile: false,
        logLevel: "silent",
        root: fileURLToPath(new URL(".", import.meta.url)),
        build: {
          write: false,
          target: "es2022",
          minify: true,
          lib: { entry, formats: ["iife"], name: "OrchestraCanvasFrame", fileName: () => "canvas-frame.js" },
        },
      });
      const results = Array.isArray(output) ? output : [output];
      const chunk = results.flatMap((result) => ("output" in result ? result.output : [])).find((item) => item.type === "chunk");
      if (!chunk || chunk.type !== "chunk") throw new Error("the canvas frame runtime did not build");
      for (const module of chunk.moduleIds) if (!module.startsWith("\0")) this.addWatchFile(module);
      return `export default ${JSON.stringify(chunk.code)};`;
    },
  };
}

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  base: "/app/",
  plugins: [react(), tailwindcss(), canvasFrame()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5190, strictPort: true, proxy: { "/v1": api, "/healthz": api } },
  preview: { port: 5191 },
  build: { target: "es2022" },
});
