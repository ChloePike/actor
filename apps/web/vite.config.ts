import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { cloudflareDev, DEV_PORTS } from "../../infra/dev.ts";
import { HOST } from "../../infra/resources.ts";
import en from "../../packages/i18n/src/locales/en.json" with { type: "json" };
import meta from "../../packages/i18n/src/locales/meta.json" with { type: "json" };
import { DEFAULT_LOCALE } from "../../packages/i18n/src/base.ts";
import { MASCOT_PATH } from "../../packages/ui/src/brand.ts";

const api = `http://localhost:${DEV_PORTS.api}`;

/** The screens people land on from outside, by the first part of the path */
const LANDING = { "": "screens/Home.tsx", p: "screens/PostDetail.tsx", u: "screens/Profile.tsx" };

/**
 * The entry learns which screen and catalog it needs only once it runs, a round trip late: index.html names them by
 * path and language (as lib/locale.ts picks it) so they download with the entry.
 */
const preloadFirstScreen: Plugin = {
  name: "preload-first-screen",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle }) {
      if (!bundle) return;
      const chunks = Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [c] : []));
      const files = (module: string) => {
        const c = chunks.find((x) => x.facadeModuleId?.endsWith(module));
        if (!c) throw new Error(`no chunk for ${module}`);
        return [c.fileName, ...c.imports].filter((f) => !html.includes(f));
      };
      const screens = Object.fromEntries(Object.entries(LANDING).map(([path, module]) => [path, files(module)]));
      const locales = Object.fromEntries(Object.keys(meta).map((l) => [l, files(`locales/${l}.json`)]));
      return [{
        tag: "script",
        injectTo: "head",
        children: `try{var s=${JSON.stringify(screens)},l=${JSON.stringify(locales)},w=localStorage.getItem("locale")||navigator.language;(l[w]||l[Object.keys(l).find(function(k){return k.split("-")[0]===w.split("-")[0]})||"${DEFAULT_LOCALE}"]).concat(s[location.pathname.split("/")[1]]||[]).forEach(function(f){var e=document.createElement("link");e.rel="modulepreload";e.href="/"+f;document.head.appendChild(e)})}catch(e){}`,
      }];
    },
  },
};

export default defineConfig(({ command }) => ({
  plugins: [react(), preloadFirstScreen, cloudflare(cloudflareDev(command))],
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
