#!/usr/bin/env node
// serve.js: a static web server for this folder, with no dependencies. Browsers load ES modules only over http(s), not
// from file:, so `npm start` serves the port at http://127.0.0.1:8000/ (PORT and HOST change it). It answers GET and
// HEAD for files under this folder only.
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || "127.0.0.1";

/** Content types by extension. */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".ico": "image/x-icon",
};

/**
 * The file a request path names, or null for a path outside the folder.
 * @param {string} urlPath
 * @returns {string|null}
 */
function fileFor(urlPath) {
  const rel = decodeURIComponent(urlPath.split("?")[0]);
  const file = path.normalize(path.join(ROOT, rel.endsWith("/") ? rel + "index.html" : rel));
  return file === ROOT || file.startsWith(ROOT + path.sep) ? file : null;
}

const server = createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  let file = null;
  try {
    file = fileFor(req.url || "/");
  } catch {
    file = null;                                 // a malformed escape in the path
  }
  let stat = null;
  try {
    stat = file && statSync(file);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found\n");
    return;
  }
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => console.log(`It Came From The Desert: http://${HOST}:${PORT}/  (Ctrl+C stops)`));
