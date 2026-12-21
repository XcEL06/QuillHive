import path from "path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Web tests render to static markup (react-dom/server), so the node
// environment is enough; no jsdom dependency needed.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
    dedupe: ["react", "react-dom"],
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
