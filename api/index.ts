import { getCache } from "@vercel/functions";
import { createApp } from "../src/app.js";
import type { Store } from "../src/extract.js";
import { geminiClient } from "../src/model.js";

// Shared by all instances in the region and kept across deployments.
const store: Store = {
  get: (key) => getCache({ namespace: "handover" }).get(key),
  set: (key, value, ttl) => getCache({ namespace: "handover" }).set(key, value, { ttl }),
};
const app = createApp(geminiClient(), store);

export default { fetch: (request: Request) => app.fetch(request) };
