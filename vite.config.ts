import { defineConfig } from "vite-plus";
import solidPlugin from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/loop-city-builder/",
  plugins: [solidPlugin(), tailwindcss()],
  build: {
    target: "esnext",
    sourcemap: true
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"]
  }
});
