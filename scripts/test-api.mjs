// scripts/test-api.mjs — local integration test for roll-number lookup & session reuse
// Run: node scripts/test-api.mjs (with dev server running on localhost:8080)

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const envFile = resolve(process.cwd(), ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq > 0) {
      const k = t.slice(0, eq).trim();
      const v = t.slice(eq + 1).trim();
      if (k && !process.env[k]) process.env[k] = v;
    }
  }
}

const rollNo = process.env.TEST_STUDENT_ID || "26L31A05DJ";
const BASE = process.env.API_BASE ?? (process.env.PORT ? `http://localhost:${process.env.PORT}` : "http://localhost:8080");

async function postAttendance(payload) {
  const res = await fetch(`${BASE}/api/attendance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  return { status: res.status, ok: res.ok, data };
}

console.log(`\n🔍 1. Live lookup for ${rollNo} at ${BASE}/api/attendance ...`);
const first = await postAttendance({ rollNo, refresh: true });
if (!first.ok) {
  console.error("❌ Lookup failed:", first.status, first.data);
  process.exit(1);
}
if (first.data.daywise?.periodsPerDay !== 8) {
  console.error(`❌ Expected periodsPerDay=8 for ${rollNo}, got:`, first.data.daywise?.periodsPerDay);
  process.exit(1);
}
console.log(`✅ HTTP ${first.status} (${first.data.responseTimeMs}ms) — ${first.data.studentName}: ${first.data.overall.attended}/${first.data.overall.total} (${first.data.overall.percentage}%), subjects=${first.data.subjects.length}, periodsPerDay=${first.data.daywise?.periodsPerDay}`);
if (first.data.daywise?.today) {
  console.log(`   Today (${first.data.daywise.today.date}): ${first.data.daywise.today.periods.join(" ")}`);
}

console.log(`\n⚡ 2. Repeat cached lookup for ${rollNo} ...`);
const cached = await postAttendance({ rollNo });
if (!cached.ok || !cached.data.cached) {
  console.error("❌ Expected cached hit:", cached);
  process.exit(1);
}
console.log(`✅ Cache hit (${cached.data.responseTimeMs}ms)`);

console.log(`\n🔁 3. Session reuse check with 26L31A05DK ...`);
const second = await postAttendance({ rollNo: "26L31A05DK" });
if (!second.ok || second.data.daywise?.periodsPerDay !== 8) {
  console.error("❌ Session reuse lookup failed:", second);
  process.exit(1);
}
console.log(`✅ HTTP ${second.status} (${second.data.responseTimeMs}ms) — ${second.data.studentName}: ${second.data.overall.attended}/${second.data.overall.total}`);

console.log(`\n🎓 4. All-years 7-period check (25, 24, 23 batches) ...`);
for (const yrRoll of ["25L31A0501", "24L31A0501", "23L31A0501"]) {
  const resYr = await postAttendance({ rollNo: yrRoll });
  if (!resYr.ok) {
    console.error(`❌ Year lookup failed for ${yrRoll}:`, resYr);
    process.exit(1);
  }
  if (resYr.data.daywise?.periodsPerDay !== 7) {
    console.error(`❌ Expected periodsPerDay=7 for ${yrRoll}, got:`, resYr.data.daywise?.periodsPerDay);
    process.exit(1);
  }
  const latest = resYr.data.daywise?.latestDay;
  if (latest && latest.periods?.length !== 7) {
    console.error(`❌ Expected 7 period slots in latestDay for ${yrRoll}, got:`, latest.periods);
    process.exit(1);
  }
  console.log(`✅ ${yrRoll} (${resYr.data.semester}) — periodsPerDay=${resYr.data.daywise.periodsPerDay}, overall=${resYr.data.overall.attended}/${resYr.data.overall.total}`);
}

console.log(`\n🚫 5. Invalid roll number check ...`);
const invalid = await postAttendance({ rollNo: "99ZZ99ZZ99" });
if (invalid.status !== 404) {
  console.error("❌ Expected 404 for unknown roll number:", invalid);
  process.exit(1);
}
console.log(`✅ HTTP ${invalid.status} — ${invalid.data.error}`);

const serialized = JSON.stringify([first.data, cached.data, second.data, invalid.data]);
const empId = (process.env.WEBPROS_EMP_ID || "").trim();
if (/staff|employee/i.test(serialized) || (empId && serialized.includes(empId))) {
  console.error("❌ Sensitive internal trace detected in API output!");
  process.exit(1);
}
console.log(`✅ Privacy check passed: zero internal session trace in responses.\n`);
