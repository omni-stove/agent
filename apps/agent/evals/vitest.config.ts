import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

// The evals call the real Anthropic API, so they live outside `pnpm test`: this config is passed only by the
// eval runners (e.g. evals/conversation/run.ts), and the default include never picks up `*.eval.ts`.
export default defineConfig({
	test: {
		root: fileURLToPath(new URL("..", import.meta.url)),
		include: ["evals/**/*.eval.ts"],
	},
});
