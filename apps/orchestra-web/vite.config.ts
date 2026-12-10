import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// The product version: the root package.json (a release tag v<version> names it).
const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

// orchestra-control serves the built app under /app/. The dev server sends the API to a local orchestra-control
// (ORCHESTRA_API, default http://localhost:8090), so the browser sees one origin and needs no CORS.
const api = process.env.ORCHESTRA_API ?? "http://localhost:8090";

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  base: "/app/",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: 5190, strictPort: true, proxy: { "/v1": api, "/healthz": api } },
  preview: { port: 5191 },
  build: { target: "es2022" },
});
