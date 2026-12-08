import fs from "node:fs";
import path from "node:path";
import { createAppServer } from "./app.js";
import { PalmaDb } from "./db.js";
import { seedCc0LinguaLibre } from "./seed.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const dbPath = process.env.PALMA_DB ?? path.join(root, "data", "palma.sqlite");
const port = Number(process.env.PORT ?? "3410");
const host = process.env.HOST ?? "127.0.0.1";

const db = new PalmaDb(dbPath);
if (db.listEntries({}).length === 0 && fs.existsSync("/home/binoui/Projects/insigne-pose-lab/poses")) {
  seedCc0LinguaLibre(db);
}

const staticDir = path.join(root, "packages", "web", "dist");
const wasmDir = path.join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const modelsDir = path.join(root, "packages", "web", "public", "models");

const server = createAppServer(db, {
  staticDir: fs.existsSync(staticDir) ? staticDir : undefined,
  wasmDir: fs.existsSync(wasmDir) ? wasmDir : undefined,
  modelsDir: fs.existsSync(modelsDir) ? modelsDir : undefined,
});

server.listen(port, host, () => {
  console.log(`Palma server listening on http://${host}:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
