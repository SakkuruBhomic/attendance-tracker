// scripts/dev-server.mjs — Minimal local dev server for testing without Vercel login
// Run: node scripts/dev-server.mjs
// Serves the API at POST /api/attendance and the HTML at GET /

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const root  = resolve(__dir, "..");

// Load .env.local
const envFile = resolve(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

// Import the handler (ESM dynamic import)
const { default: handler } = await import("../api/attendance.js");

const PORT = parseInt(process.env.PORT, 10) || 8080;
const server = createServer(async (req, res) => {
  // Serve index.html for all non-API routes
  if (!req.url.startsWith("/api/")) {
    const html = readFileSync(resolve(root, "public/index.html"));
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(html);
  }

  // Collect body for POST
  let body = "";
  req.on("data", chunk => body += chunk);
  req.on("end", async () => {
    // Build a minimal req/res shim compatible with the handler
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
        res.writeHead(this.statusCode, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(data));
      },
      end() { res.writeHead(this.statusCode, headers); res.end(); },
    };
    try {
      await handler(shimReq, shimRes);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  });
});

server.listen(PORT, () => {
  console.log(`\n✅ Dev server running at http://localhost:${PORT}/`);
  console.log(`   API endpoint: POST http://localhost:${PORT}/api/attendance`);
  console.log(`   Press Ctrl+C to stop.\n`);
});
