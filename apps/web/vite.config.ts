import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflareDev, DEV_PORTS } from "../../infra/dev.ts";

const api = `http://localhost:${DEV_PORTS.api}`;

export default defineConfig(({ command }) => ({
  plugins: [react(), cloudflare(cloudflareDev(command))],
  // The Workers plugin handles every WebSocket upgrade on the dev server, so the SPA connects to realtime directly
  // MEDIA_ORIGIN (a build variable) lets the app ask for resized pictures (sizedImage in @app/ui)
  define: {
    "import.meta.env.VITE_MEDIA_ORIGIN": JSON.stringify(process.env.MEDIA_ORIGIN ?? ""),
    ...(command === "serve" ? { "import.meta.env.VITE_REALTIME_ORIGIN": JSON.stringify(`ws://localhost:${DEV_PORTS.realtime}`) } : {}),
  },
  server: {
    port: DEV_PORTS.web,
    strictPort: true,
    // Production serves these from the same hostname via routes (infra/resources.ts); locally the dev server proxies them.
    proxy: {
      "/api": api,
      "/oauth": api,
      "/.well-known": api,
    },
  },
  build: {
    // Split vendor code so app deploys don't invalidate the cached framework chunk.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) return "react";
          if (id.includes("@bufbuild/protobuf")) return "protobuf";
          if (id.includes("@tanstack")) return "query";
        },
      },
    },
  },
}));
