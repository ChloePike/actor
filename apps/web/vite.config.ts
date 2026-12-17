import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { cloudflareDev, DEV_PORTS } from "../../infra/dev.ts";

const api = `http://localhost:${DEV_PORTS.api}`;

/** The home screen's own chunks start with the page instead of after the entry chunk has run (every path shares index.html) */
const preloadHome: Plugin = {
  name: "preload-home",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle }) {
      const chunks = Object.values(bundle ?? {}).filter((c) => c.type === "chunk");
      const home = chunks.find((c) => c.facadeModuleId?.endsWith("/screens/Home.tsx"));
      if (!home) throw new Error("preload-home: no chunk for screens/Home.tsx");
      const files = [home.fileName, ...home.imports].map((f) => `/${f}`).filter((f) => !html.includes(f));
      return [{ tag: "script", injectTo: "head", children: `if (location.pathname === "/") ${JSON.stringify(files)}.forEach(function (f) { var l = document.createElement("link"); l.rel = "modulepreload"; l.href = f; document.head.append(l); });` }];
    },
  },
};

export default defineConfig(({ command }) => ({
  plugins: [react(), preloadHome, cloudflare(cloudflareDev(command))],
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
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Vendor code apart, so an app deploy does not invalidate the cached framework chunk
            { name: "react", test: /node_modules[\\/](react|scheduler)/, priority: 3 },
            { name: "protobuf", test: /@bufbuild[\\/]protobuf/, priority: 3 },
            { name: "query", test: /@tanstack/, priority: 3 },
            // What several screens share is one file, not a request per component
            { name: "shared", test: /(apps[\\/]web[\\/]src|packages[\\/]ui)[\\/]/, minShareCount: 4, priority: 1 },
          ],
        },
      },
    },
  },
}));
