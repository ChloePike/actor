import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cloudflareDev, DEV_PORTS } from "../../infra/dev.ts";

export default defineConfig(({ command }) => ({
  plugins: [react(), cloudflare(cloudflareDev(command))],
  server: {
    port: DEV_PORTS.admin,
    strictPort: true,
    proxy: { "/api": `http://localhost:${DEV_PORTS.api}` },
  },
}));
