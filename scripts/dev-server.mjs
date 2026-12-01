// scripts/dev-server.mjs — Minimal local dev server
// Run: node scripts/dev-server.mjs
// Serves the API at POST /api/attendance and static assets from public/

import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const root  = resolve(__dir, "..");
const publicDir = resolve(root, "public");

// Load .env.local
const envFile = resolve(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key && !process.env[key]) process.env[key] = val;
  }
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".mjs":  "application/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/manifest+json; charset=utf-8",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".ico":  "image/x-icon",
};

// Import the handler (ESM dynamic import after env is loaded)
const { default: handler } = await import("../api/attendance.js");

const PORT = parseInt(process.env.PORT, 10) || 8080;
const server = createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  // Serve static files from public/ for non-API routes
  if (!urlPath.startsWith("/api/")) {
    const relPath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const candidate = resolve(publicDir, relPath);
    const target =
      candidate.startsWith(publicDir) && existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : resolve(publicDir, "index.html");
    const ext = extname(target).toLowerCase();
    const headers = { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" };
    if (ext === ".html" || ext === ".js") headers["Cache-Control"] = "no-cache";
    res.writeHead(200, headers);
    return res.end(readFileSync(target));
  }

  // Collect body for API
  let body = "";
  req.on("data", chunk => body += chunk);
  req.on("end", async () => {
    const shimReq = {
      method:  req.method,
      url:     req.url,
      headers: req.headers,
      body,
    };
    const headers = {};
    const shimRes = {
      statusCode: 200,
      setHeader: (k, v) => { headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) {
        res.writeHead(this.statusCode, { "Content-Type": "application/json; charset=utf-8", ...headers });
        res.end(JSON.stringify(data));
      },
      end() { res.writeHead(this.statusCode, headers); res.end(); },
    };
    try {
      await handler(shimReq, shimRes);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n✅ Server running at http://localhost:${PORT}/`);
  console.log(`   API endpoint: POST http://localhost:${PORT}/api/attendance`);
  console.log(`   Press Ctrl+C to stop.\n`);
});
