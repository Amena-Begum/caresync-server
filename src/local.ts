import { createApp } from "./create-app.js";
import { env } from "./config/env.js";

const port = env.port();
createApp().listen(port, () => console.log(`CareSync API listening on http://localhost:${port}`));
