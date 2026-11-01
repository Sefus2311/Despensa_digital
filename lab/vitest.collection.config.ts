import { defineConfig } from "vitest/config";
import path from "node:path";

// Solo para lab/collection-run.ts. Fuera de `npm run test`.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "..") } },
  test: {
    environment: "node",
    include: ["lab/collection-run.ts"],
    testTimeout: 7_200_000,
    root: path.resolve(__dirname, ".."),
  },
});
