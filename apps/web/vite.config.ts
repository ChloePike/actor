import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflareDev, DEV_PORTS } from "../../infra/dev.ts";
import { HOST } from "../../infra/resources.ts";
import en from "../../packages/i18n/src/locales/en.json" with { type: "json" };
import { MASCOT_PATH } from "../../packages/ui/src/brand.ts";

const api = `http://localhost:${DEV_PORTS.api}`;

export default defineConfig(({ command }) => ({
  plugins: [react(), cloudflare(cloudflareDev(command))],
  // The Workers plugin handles every WebSocket upgrade on the dev server, so the SPA connects to realtime directly
  // MEDIA_ORIGIN (a build variable) lets the app ask for resized pictures (sizedImage in @app/ui)
  define: {
    "import.meta.env.VITE_MEDIA_ORIGIN": JSON.stringify(process.env.MEDIA_ORIGIN ?? ""),
    // For index.html
    "import.meta.env.VITE_SITE_ORIGIN": JSON.stringify(`https://${HOST}`),
    "import.meta.env.VITE_DESCRIPTION": JSON.stringify(en["login.tagline"].replace("\n", " ")),
    "import.meta.env.VITE_MASCOT": JSON.stringify(MASCOT_PATH),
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
