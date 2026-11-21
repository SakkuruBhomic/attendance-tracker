// scripts/test-api.mjs — local integration test (uses .env.local credentials)
// Run: node scripts/test-api.mjs
// Never hardcodes credentials; reads from env or .env.local

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

// Load .env.local if present
const envFile = resolve(process.cwd(), ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

const studentId = process.env.TEST_STUDENT_ID;
const password  = process.env.TEST_PASSWORD;

if (!studentId || !password) {
  console.error("❌  Set TEST_STUDENT_ID and TEST_PASSWORD in .env.local");
  process.exit(1);
}

const BASE = process.env.API_BASE ?? (process.env.PORT ? `http://localhost:${process.env.PORT}` : "http://localhost:8080");
console.log(`\n🔍 Calling ${BASE}/api/attendance ...`);

const res = await fetch(`${BASE}/api/attendance`, {
  method:  "POST",
  headers: { "Content-Type": "application/json" },
  body:    JSON.stringify({ studentId, password }),
});

const data = await res.json();

// Mask the password in any output (it won't appear in JSON but be safe)
const safe = JSON.stringify(data, null, 2);
console.log(`\n✅ HTTP ${res.status}\n`);
console.log(safe.replace(new RegExp(password, "g"), "****"));

if (!res.ok) process.exit(1);
