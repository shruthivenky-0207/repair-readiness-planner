import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiTarget = process.env.RRP_API_URL ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": apiTarget },
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: { "/api": apiTarget },
  },
  build: {
    chunkSizeWarningLimit: 1600,
  },
});
