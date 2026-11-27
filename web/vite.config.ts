import path from "node:path"
import { defineConfig } from "vite"
import { devtools } from "@tanstack/devtools-vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// Env lives in the repo-root .env (shared with the worker and contracts tooling).
// Only VITE_* vars reach the client bundle; server modules read process.env via @/server/env.
const repoRoot = path.resolve(import.meta.dirname, "..")

const config = defineConfig({
  envDir: repoRoot,
  resolve: { tsconfigPaths: true },
  server: {
    // Keep the dev server from watching runtime data (uploaded / generated media).
    watch: { ignored: ["**/.data/**"] },
  },
  plugins: [
    devtools(),
    tailwindcss(),
    tanstackStart({
      importProtection: {
        // Server-only modules carry `import "@tanstack/react-start/server-only"`; also deny the
        // worker tree from the client outright.
        client: { files: ["**/*.server.*", "**/src/worker/**"] },
      },
    }),
    viteReact(),
  ],
})

export default config
