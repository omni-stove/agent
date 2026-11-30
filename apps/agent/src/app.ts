import { Hono } from "hono";
import type { Env } from "./types";

/**
 * The Worker's HTTP routes.
 *
 * Kept apart from src/index.ts so that tests can import it under Node: the entry also exports the Agent
 * classes, whose `agents` import needs the Workers runtime (`cloudflare:workers`).
 */
const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => {
	return c.text("Hello Hono!");
});

export default app;
