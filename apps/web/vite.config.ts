import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), cloudflare()],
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
});
