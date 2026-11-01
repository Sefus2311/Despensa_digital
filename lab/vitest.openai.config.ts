import { defineConfig } from "vitest/config";
import path from "node:path";

// Solo para lab/openai-run.ts. Fuera de `npm run test`: nunca llama a OpenAI si no se
// lanza a propósito con esta configuración y LAB_OPENAI_RUN=1.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "..") } },
  test: {
    environment: "node",
    include: ["lab/openai-run.ts"],
    testTimeout: 400_000,
    root: path.resolve(__dirname, ".."),
  },
});
