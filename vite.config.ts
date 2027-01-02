import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

/** Dev server: /hotspot/<nasId> is the captive portal page (Vercel does the same with a rewrite). */
const portalDevRoute = (): Plugin => ({
  name: "netport-portal-route",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url?.startsWith("/hotspot/")) {
        const q = req.url.indexOf("?");
        req.url = `/portal.html${q >= 0 ? req.url.slice(q) : ""}`;
      }
      next();
    });
  },
});

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), portalDevRoute()],
  build: {
    manifest: true,
    rollupOptions: {
      // Two pages: the app, and the captive portal (its own tiny bundle, no React, §5.6).
      input: { main: path.resolve(__dirname, "index.html"), portal: path.resolve(__dirname, "portal.html") },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
}));
