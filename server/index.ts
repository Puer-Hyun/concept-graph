import { createAppServer } from "./app.js";

const port = Number(process.env.PORT || 4310);
const host = process.env.HOST || "127.0.0.1";

const handle = createAppServer();

handle.server.listen(port, host, () => {
  console.log(`ConceptGraph server listening on http://${host}:${port}`);
});

const shutdown = async () => {
  await handle.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
