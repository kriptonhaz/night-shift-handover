import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createApp } from "./app.js";
import { geminiClient } from "./model.js";

// Vercel serves public/ itself; this server does the same for local work.
const root = new Hono();
root.use("*", serveStatic({ root: "./public" }));
root.route("/", createApp(geminiClient()));
const port = Number(process.env.PORT || 3000);
serve({ fetch: root.fetch, port, hostname: "127.0.0.1" }, () => console.log(`http://localhost:${port}`));
