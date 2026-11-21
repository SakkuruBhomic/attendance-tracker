// api/attendance.js — Vercel serverless function (Node.js)
// Logs in to webprosindia.com/vignanit/ as a student, fetches attendance, returns JSON.
// All parsing lives in parseAttendanceHtml() at the bottom — fix selectors there if the portal changes.

import crypto from "node:crypto";
import { load } from "cheerio";

// ── constants ────────────────────────────────────────────────────────────────
const BASE = "https://webprosindia.com/vignanit";
const LOGIN_URL = `${BASE}/Default.aspx?ReturnUrl=%2fvignanit%2f`;
const MASTER_URL = `${BASE}/StudentMaster.aspx`;
const ATTENDANCE_URL = `${BASE}/Academics/StudentAttendance.aspx?scrid=3&showtype=SA`;
const AJAX_URL = `${BASE}/ajax/StudentAttendance,App_Web_studentattendance.aspx.a2a1b31c.ashx?_method=ShowAttendance&_session=r`;
const LOGOUT_URL = MASTER_URL;

// AES-128-CBC key & IV the portal uses to encrypt the password before POST
const AES_KEY = "8701661282118308"; // 16 bytes UTF-8
const TIMEOUT_MS = 25_000;

// ── in-memory rate limiting (best-effort, resets on cold start) ──────────────
const ipHits = new Map();   // ip → { count, resetAt }
const idHits = new Map();   // studentId → { count, resetAt }
const WINDOW_MS = 60_000;
const IP_LIMIT = 10;
const ID_LIMIT = 5;

function rateCheck(map, key, limit) {
  const now = Date.now();
  let rec = map.get(key);
  if (!rec || now > rec.resetAt) rec = { count: 0, resetAt: now + WINDOW_MS };
  rec.count++;
  map.set(key, rec);
  return rec.count > limit;
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** AES-128-CBC encrypt with PKCS7 — mirrors the portal's client-side JS */
function encryptPassword(plaintext) {
  const key = Buffer.from(AES_KEY, "utf8");
  const iv  = Buffer.from(AES_KEY, "utf8");
  const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
  return cipher.update(plaintext, "utf8", "base64") + cipher.final("base64");
}

/** Merge Set-Cookie header values into a cookie jar string */
function mergeCookies(existing, setCookieHeaders) {
  const jar = new Map();
  for (const p of (existing || "").split(";").map(s => s.trim()).filter(Boolean)) {
    const [n, ...rest] = p.split("=");
    jar.set(n.trim(), rest.join("=").trim());
  }
  for (const header of (setCookieHeaders || [])) {
    const part = header.split(";")[0].trim();
    const [n, ...rest] = part.split("=");
    jar.set(n.trim(), rest.join("=").trim());
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function getSetCookies(resp) {
  // fetch API: headers.getSetCookie() is Node 18+; fall back gracefully
  if (typeof resp.headers.getSetCookie === "function") return resp.headers.getSetCookie();
  const raw = resp.headers.get("set-cookie");
  return raw ? raw.split(/,(?=[^ ])/) : [];
}

/** Fetch a URL with a shared cookie jar; throws on network error or timeout */
async function portalFetch(url, { method = "GET", body, headers = {}, cookies = "" } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Accept": "text/html,*/*",
        ...(cookies ? { Cookie: cookies } : {}),
        ...headers,
      },
      body,
      redirect: "manual",
      signal: ctrl.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** Extract a hidden-input value by name from raw HTML */
function extractHidden(html, name) {
  const m = html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`));
  return m ? m[1] : "";
}

// ── main portal scraper ───────────────────────────────────────────────────────

async function fetchAttendance(studentId, password) {
  let cookies = "";

  // ── 1. GET login page → capture VIEWSTATE etc. ──────────────────────────
  const loginPageRes = await portalFetch(LOGIN_URL);
  if (!loginPageRes.ok && loginPageRes.status !== 302)
    throw { status: 502, message: "Could not load the college portal." };
  cookies = mergeCookies(cookies, getSetCookies(loginPageRes));
  const loginHtml = await loginPageRes.text();

  const viewstate          = extractHidden(loginHtml, "__VIEWSTATE");
  const viewstategen       = extractHidden(loginHtml, "__VIEWSTATEGENERATOR");
  const eventvalidation    = extractHidden(loginHtml, "__EVENTVALIDATION");
  if (!viewstate)
    throw { status: 502, message: "Portal login page did not load correctly." };

  // ── 2. POST login form with AES-encrypted password ───────────────────────
  const encPwd = encryptPassword(password);
  const params = new URLSearchParams({
    __VIEWSTATE:          viewstate,
    __VIEWSTATEGENERATOR: viewstategen,
    __EVENTVALIDATION:    eventvalidation,
    txtId2:               studentId,  // STUDENT login box (box 2)
    txtPwd2:              encPwd,
    hdnpwd2:              encPwd,
    "imgBtn2.x":          "15",
    "imgBtn2.y":          "10",
  });

  const loginRes = await portalFetch(LOGIN_URL, {
    method:  "POST",
    body:    params.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded",
                Referer: LOGIN_URL },
    cookies,
  });
  cookies = mergeCookies(cookies, getSetCookies(loginRes));

  // Success = 302 to StudentMaster.aspx; anything else means bad credentials
  if (loginRes.status !== 302 || !(loginRes.headers.get("location") || "").includes("StudentMaster")) {
    throw { status: 401, message: "Invalid student ID or password." };
  }

  // ── 3. GET StudentMaster.aspx → extract student name ────────────────────
  const masterRes = await portalFetch(MASTER_URL, { cookies });
  cookies = mergeCookies(cookies, getSetCookies(masterRes));
  const masterHtml = await masterRes.text();
  // Student name is in <span id="lblUser">Hi... SAKKURU BHOMIC</span>
  const nameMatch = masterHtml.match(/id="lblUser">([^<]+)</);
  const rawName = nameMatch ? nameMatch[1].replace(/^Hi\.\.\.\s*/i, "").trim() : "";

  // ── 4. GET attendance page (establishes attendance session context) ───────
  await portalFetch(ATTENDANCE_URL, { cookies });

  // ── 5. POST to AJAX ShowAttendance — "Till Now" mode (empty dates) ────────
  // Body format: "key=value\r\nkey=value\r\n..." (portal's custom AJAX protocol)
  const ajaxBody = `rollNo=${encodeURIComponent(studentId)}\r\nfromDate=\r\ntoDate=\r\nexcludeothersubjects=false`;
  const ajaxRes = await portalFetch(AJAX_URL, {
    method:  "POST",
    body:    ajaxBody,
    headers: {
      "Content-Type": "text/plain; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: ATTENDANCE_URL,
    },
    cookies,
  });
  const ajaxRaw = await ajaxRes.text();

  // ── 6. POST logout (fire-and-forget; we have the data) ───────────────────
  try {
    const masterVs  = extractHidden(masterHtml, "__VIEWSTATE");
    const masterVsg = extractHidden(masterHtml, "__VIEWSTATEGENERATOR");
    const masterEv  = extractHidden(masterHtml, "__EVENTVALIDATION");
    const logoutParams = new URLSearchParams({
      __VIEWSTATE:          masterVs,
      __VIEWSTATEGENERATOR: masterVsg,
      __EVENTVALIDATION:    masterEv,
      __EVENTTARGET:        "lnkLogOut",
      __EVENTARGUMENT:      "",
    });
    portalFetch(LOGOUT_URL, {
      method:  "POST",
      body:    logoutParams.toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      cookies,
    }).catch(() => {}); // best-effort
  } catch (_) {}

  // ── 7. Parse the attendance HTML fragment ─────────────────────────────────
  return parseAttendanceHtml(ajaxRaw, rawName);
}

// ── HTML PARSER — fix this function if the portal's markup changes ────────────
// The AJAX response is a JS string literal starting with ' and ending with '
// containing escaped HTML (\\' for quotes, etc.)
function parseAttendanceHtml(raw, studentName) {
  // Strip the outer JS string wrapper and unescape \\'
  const html = raw
    .replace(/^'\s*/, "")
    .replace(/\s*'\s*$/, "")
    .replace(/\\'/g, "'")
    .replace(/\\r\\n/g, "\n");

  if (!html || html.includes("r.error")) {
    throw { status: 502, message: "Could not retrieve attendance data from the portal." };
  }

  const $ = load(html);

  // Subject table: class="cellBorder", columns: Sl.No. | Subject | Held | Attend | %
  const subjects = [];
  let totalHeld = 0, totalAttended = 0;

  $("table.cellBorder tr").each((i, row) => {
    const cells = $(row).find("td");
    if (cells.length !== 5) return; // skip header rows
    const slNo = $(cells[0]).text().trim();
    if (!/^\d+$/.test(slNo)) return; // skip the TOTAL row (colspan=2)

    const name     = $(cells[1]).text().trim();
    const held     = parseInt($(cells[2]).text().trim(), 10) || 0;
    const attended = parseInt($(cells[3]).text().trim(), 10) || 0;
    const pctRaw   = parseFloat($(cells[4]).text().trim()) || 0;
    const pct      = held > 0 ? parseFloat(((attended / held) * 100).toFixed(2)) : 0;

    subjects.push({ name, attended, total: held, percentage: pct });
  });

  // Overall: sum all subjects (or use the TOTAL row if present)
  // The portal renders a TOTAL row with colspan=2 that we can also read
  let overallAttended = 0, overallHeld = 0;
  $("table.cellBorder tr.reportHeading2WithBackground td").each((i, td) => {
    // TOTAL row: 4 cells (colspan-2 "TOTAL", Held, Attend, %)
    // We just sum subjects ourselves for reliability
  });
  subjects.forEach(s => { overallAttended += s.attended; overallHeld += s.total; });
  const overallPct = overallHeld > 0
    ? parseFloat(((overallAttended / overallHeld) * 100).toFixed(2)) : 0;

  return {
    studentName: studentName || null,
    overall: { attended: overallAttended, total: overallHeld, percentage: overallPct },
    subjects,
    fetchedAt: new Date().toISOString(),
  };
}

// ── Vercel edge-compatible handler ────────────────────────────────────────────
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST")    return res.status(405).json({ error: "Method not allowed." });

  // Parse body
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; }
  catch { return res.status(400).json({ error: "Invalid JSON body." }); }

  const { studentId, password } = body || {};
  if (!studentId || !password || typeof studentId !== "string" || typeof password !== "string")
    return res.status(400).json({ error: "studentId and password are required." });
  if (studentId.length > 20 || password.length > 64)
    return res.status(400).json({ error: "Input too long." });

  // Rate limiting
  const ip = req.headers["x-forwarded-for"]?.split(",")[0] ?? "unknown";
  const sid = studentId.toUpperCase();
  if (rateCheck(ipHits, ip, IP_LIMIT))
    return res.status(429).json({ error: "Too many requests. Please wait a minute." });
  if (rateCheck(idHits, sid, ID_LIMIT))
    return res.status(429).json({ error: "Too many requests for this student ID. Please wait." });

  try {
    const data = await fetchAttendance(studentId, password);
    return res.status(200).json(data);
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    if (err?.name === "AbortError") return res.status(504).json({ error: "The college portal timed out. Try again." });
    return res.status(502).json({ error: "Could not reach the college portal. Try again later." });
  }
}
