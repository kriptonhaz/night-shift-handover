import { createApp } from "../src/app.js";
import { geminiClient } from "../src/model.js";

const app = createApp(geminiClient());

export default { fetch: (request: Request) => app.fetch(request) };
