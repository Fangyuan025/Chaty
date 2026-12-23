import { defineConfig } from "vite";

/** The agent loop for editors' sessions, as one script: `chaty-headless`
 *  carries it (src-tauri/build.rs) and runs it in QuickJS. */
export default defineConfig({
  publicDir: false,
  define: { "import.meta.env.DEV": "false", "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: "dist-acp",
    target: "es2023",
    minify: "esbuild",
    lib: { entry: "src/acp/main.ts", formats: ["iife"], name: "ChatyAgent", fileName: () => "agent.js" },
  },
});
