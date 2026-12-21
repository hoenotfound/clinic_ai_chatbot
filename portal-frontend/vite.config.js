import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { randomUUID } from "node:crypto";

// Generate once per build so the served manifest and compiled browser bundle
// always agree, even on a rebuild of the same source commit.
const buildVersion = randomUUID();

// https://vite.dev/config/
export default defineConfig({
  define: { "import.meta.env.VITE_PORTAL_BUILD_VERSION": JSON.stringify(buildVersion) },
  plugins: [react(), tailwindcss(), {
    name: "portal-build-version",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "portal-build-version.json",
        source: JSON.stringify({ buildVersion }) });
    },
  }],
  server: {
    proxy: {
      // Forwards API calls to the backend during local dev, so cookies work
      // same-origin from the browser's perspective (no CORS setup needed).
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
});
