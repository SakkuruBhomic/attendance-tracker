// api/attendance.js — Vercel serverless function & local API handler
// Looks up student attendance by roll number using a persistent server-side portal session.

import crypto from "node:crypto";
import { load } from "cheerio";
import { lookupNsrit } from "../lib/nsrit.js";

// ── Portal Endpoints & Constants ─────────────────────────────────────────────
const BASE = "https://webprosindia.com/vignanit";
const LOGIN_URL = `${BASE}/Default.aspx?ReturnUrl=%2fvignanit%2f`;
const MAIN_URL = `${BASE}/main.aspx`;
const PERFORMANCE_AJAX = `${BASE}/ajax/Academics_performance_present,App_Web_performance_present.aspx.a2a1b31c.ashx?_method=ShowPerformance&_session=no`;
const DAYWISE_AJAX = `${BASE}/ajax/Academics_rptstudentdayattendance,App_Web_rptstudentdayattendance.aspx.a2a1b31c.ashx?_method=StudentDaywiseAttendance&_session=no`;

// Portal AES-128-CBC parameter encryption key & IV
const AES_KEY = "8701661282118308";
const TIMEOUT_MS = 25_000;

// ── Persistent Session & Lookup Cache (reused across requests) ───────────────
const SESSION_MAX_AGE_MS = 25 * 60 * 1000; // proactive refresh window (25 min)
const CACHE_TTL_MS = 2 * 60 * 1000;        // 2-minute roll-number response cache

let sessionCookies = "";
let sessionCreatedAt = 0;
let loginPromise = null;

const rollCache = new Map();      // rollNo -> { data, cachedAt }
const inflightLookups = new Map(); // rollNo -> Promise

// ── In-memory Rate Limiting ──────────────────────────────────────────────────
const ipHits = new Map();   // ip -> { count, resetAt }
const rollHits = new Map(); // rollNo -> { count, resetAt }
const WINDOW_MS = 60_000;
const IP_LIMIT = 30;
const ROLL_LIMIT = 15;

function rateCheck(map, key, limit) {
  const now = Date.now();
  let rec = map.get(key);
  if (!rec || now > rec.resetAt) rec = { count: 0, resetAt: now + WINDOW_MS };
  rec.count++;
  map.set(key, rec);
  return rec.count > limit;
}

// ── Crypto & HTTP Helpers ────────────────────────────────────────────────────

function encryptPassword(plaintext) {
  const key = Buffer.from(AES_KEY, "utf8");
  const cipher = crypto.createCipheriv("aes-128-cbc", key, key);
  return cipher.update(plaintext, "utf8", "base64") + cipher.final("base64");
}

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
  if (typeof resp.headers.getSetCookie === "function") return resp.headers.getSetCookie();
  const raw = resp.headers.get("set-cookie");
  return raw ? raw.split(/,(?=[^ ])/) : [];
}

async function portalFetch(url, { method = "GET", body, headers = {}, cookies = "" } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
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
  } finally {
    clearTimeout(timer);
  }
}

function extractHidden(html, name) {
  const m = html.match(new RegExp(`name="${name}"[^>]*value="([^"]*)"`));
  return m ? m[1] : "";
}

function getPortalCredentials() {
  const empId = (process.env.WEBPROS_EMP_ID || "").trim();
  const empPwd = process.env.WEBPROS_EMP_PASSWORD || "";
  if (!empId || !empPwd) {
    throw { status: 503, message: "Attendance lookup service is temporarily unavailable." };
  }
  return { empId, empPwd };
}

// ── Shared Persistent Session Manager ────────────────────────────────────────

async function performPortalLogin() {
  const { empId, empPwd } = getPortalCredentials();
  let cookies = "";

  const loginPageRes = await portalFetch(LOGIN_URL);
  if (!loginPageRes.ok && loginPageRes.status !== 302) {
    throw { status: 502, message: "Could not reach the college portal." };
  }
  cookies = mergeCookies(cookies, getSetCookies(loginPageRes));
  const loginHtml = await loginPageRes.text();

  const viewstate = extractHidden(loginHtml, "__VIEWSTATE");
  const viewstategen = extractHidden(loginHtml, "__VIEWSTATEGENERATOR");
  const eventvalidation = extractHidden(loginHtml, "__EVENTVALIDATION");
  if (!viewstate) {
    throw { status: 502, message: "College portal did not respond as expected." };
  }

  const encPwd = encryptPassword(empPwd);
  const params = new URLSearchParams({
    __VIEWSTATE: viewstate,
    __VIEWSTATEGENERATOR: viewstategen,
    __EVENTVALIDATION: eventvalidation,
    txtId1: empId,
    txtPwd1: encPwd,
    hdnpwd1: encPwd,
    "imgBtn1.x": "15",
    "imgBtn1.y": "10",
  });

  const loginRes = await portalFetch(LOGIN_URL, {
    method: "POST",
    body: params.toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: LOGIN_URL,
    },
    cookies,
  });
  cookies = mergeCookies(cookies, getSetCookies(loginRes));

  const location = loginRes.headers.get("location") || "";
  if (loginRes.status !== 302 || !location.toLowerCase().includes("main.aspx")) {
    throw { status: 503, message: "Attendance service authentication failed. Please try again later." };
  }

  sessionCookies = cookies;
  sessionCreatedAt = Date.now();
  return sessionCookies;
}

async function ensureSession(forceRefresh = false) {
  const expired = !sessionCookies || (Date.now() - sessionCreatedAt) >= SESSION_MAX_AGE_MS;
  if (!forceRefresh && !expired) {
    return sessionCookies;
  }

  if (!loginPromise) {
    loginPromise = performPortalLogin().finally(() => {
      loginPromise = null;
    });
  }
  return loginPromise;
}

function isSessionExpiredResponse(raw) {
  if (!raw || typeof raw !== "string") return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (
    trimmed.includes("<!DOCTYPE") ||
    trimmed.includes("College Automation Package") ||
    trimmed.includes("txtId1") ||
    trimmed.includes("Session Expired")
  ) {
    return true;
  }
  return false;
}

// ── AJAX HTML Unwrapper & Parsers ────────────────────────────────────────────

function unwrapAjaxHtml(raw) {
  return String(raw || "")
    .trim()
    .replace(/^'\s*/, "")
    .replace(/\s*'\s*$/, "")
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n");
}

function parsePerformanceHtml(raw, rollNo) {
  const html = unwrapAjaxHtml(raw);

  if (!html || html.includes("r.error")) {
    throw { status: 502, message: "Could not retrieve attendance data from the portal." };
  }
  if (/sorry,\s*database\s*error|invalid\s*roll/i.test(html)) {
    throw { status: 404, message: `No attendance record found for roll number ${rollNo}.` };
  }

  const $ = load(html);

  // Extract metadata from the top student details table
  let parsedRoll = rollNo;
  let studentName = null;
  let course = null;
  let semester = null;
  let branch = null;

  $("table tr").each((_, tr) => {
    const cells = $(tr).children("td");
    for (let i = 0; i < cells.length - 1; i++) {
      const label = $(cells[i]).text().replace(/\s+/g, " ").trim().toLowerCase();
      const val = $(cells[i + 1]).text().replace(/\s+/g, " ").trim();
      if (!val) continue;
      if (label === "rollno:" || label === "roll no:") parsedRoll = val.toUpperCase();
      else if (label === "name:") studentName = val;
      else if (label === "course:") course = val;
      else if (label === "semester:") semester = val;
      else if (label === "branch:") branch = val;
    }
  });

  // Extract subject attendance rows
  const subjects = [];
  let tableFound = false;
  let totalHeldRow = null;
  let totalAttendedRow = null;
  let totalPctRow = null;

  $("table.cellBorder tr").each((_, row) => {
    tableFound = true;
    const cells = $(row).find("td");

    if (cells.length === 4 && /total/i.test($(cells[0]).text())) {
      totalHeldRow = parseInt($(cells[1]).text().trim(), 10);
      totalAttendedRow = parseInt($(cells[2]).text().trim(), 10);
      const p = parseFloat($(cells[3]).text().trim());
      if (!Number.isNaN(p)) totalPctRow = p;
      return;
    }

    if (cells.length !== 5) return;
    const slNo = $(cells[0]).text().trim();
    if (!/^\d+$/.test(slNo)) return;

    const name = $(cells[1]).text().replace(/\s+/g, " ").trim();
    const held = parseInt($(cells[2]).text().trim(), 10) || 0;
    const attended = parseInt($(cells[3]).text().trim(), 10) || 0;
    const pct = held > 0 ? parseFloat(((attended / held) * 100).toFixed(2)) : 0;

    subjects.push({ name, attended, total: held, percentage: pct });
  });

  if (!tableFound || (!studentName && subjects.length === 0)) {
    throw { status: 404, message: `No attendance record found for roll number ${rollNo}.` };
  }

  let overallAttended = 0;
  let overallHeld = 0;
  for (const s of subjects) {
    overallAttended += s.attended;
    overallHeld += s.total;
  }

  if (Number.isInteger(totalHeldRow) && Number.isInteger(totalAttendedRow)) {
    overallHeld = totalHeldRow;
    overallAttended = totalAttendedRow;
  }

  const overallPct = overallHeld > 0
    ? (typeof totalPctRow === "number" && !Number.isNaN(totalPctRow)
        ? parseFloat(totalPctRow.toFixed(2))
        : parseFloat(((overallAttended / overallHeld) * 100).toFixed(2)))
    : 0;

  return {
    rollNo: parsedRoll,
    studentName,
    course,
    semester,
    branch,
    overall: {
      attended: overallAttended,
      total: overallHeld,
      percentage: overallPct,
    },
    subjects,
  };
}

function getTodayIST() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.day}/${map.month}/${map.year}`;
}

function normalizePeriodMark(rawText) {
  const t = (rawText || "").replace(/\s+/g, "").toUpperCase();
  if (t === "P" || t === "PRESENT") return "P";
  if (t === "A" || t === "AB" || t === "ABSENT") return "A";
  return "-";
}

function getDefaultPeriodsForRoll(rollNo) {
  const normalized = String(rollNo || "").trim().toUpperCase();
  if (/^(23|24|25)/.test(normalized)) return 7;
  if (/^26/.test(normalized)) return 8;
  return 8;
}

function resolvePeriodsPerDay(rollNo, detectedPeriodsPerDay = null) {
  const normalized = String(rollNo || "").trim().toUpperCase();
  if (/^(23|24|25)/.test(normalized)) return 7;
  if (Number.isInteger(detectedPeriodsPerDay) && detectedPeriodsPerDay > 0) {
    return detectedPeriodsPerDay;
  }
  return getDefaultPeriodsForRoll(normalized);
}

function parseDaywiseHtml(raw, rollNo = "") {
  const html = unwrapAjaxHtml(raw);
  const todayIST = getTodayIST();
  const defaultPeriods = getDefaultPeriodsForRoll(rollNo);

  const fallback = {
    semesterStart: null,
    semesterEnd: null,
    academicYear: null,
    reportDate: todayIST,
    periodsPerDay: defaultPeriods,
    detectedPeriodsPerDay: defaultPeriods,
    todayDate: todayIST,
    hasTodayRecord: false,
    today: null,
    latestDay: null,
    recentDays: [],
  };

  if (!html || html.includes("r.error") || /invalid\s*roll/i.test(html)) {
    return fallback;
  }

  const $ = load(html);

  let semesterStart = null;
  let semesterEnd = null;
  let academicYear = null;
  let reportDate = todayIST;

  $("table.reportData2 td").each((_, td) => {
    const text = $(td).text().replace(/\s+/g, " ").trim();
    if (/^Semester Starting Date:/i.test(text)) {
      semesterStart = text.split(":").slice(1).join(":").trim() || null;
    } else if (/^Semester Ending Date:/i.test(text)) {
      semesterEnd = text.split(":").slice(1).join(":").trim() || null;
    } else if (/^Acadamic Year:/i.test(text) || /^Academic Year:/i.test(text)) {
      academicYear = text.split(":").slice(1).join(":").trim() || null;
    } else if (/^Report Generated On:/i.test(text)) {
      reportDate = text.split(":").slice(1).join(":").trim() || todayIST;
    }
  });

  // Dynamically identify P1..PN column indices from the header row
  const headerRow = $("tr.reportHeading2WithBackground").first();
  let dateCol = 1;
  let dayCol = 2;
  const periodCols = [];
  let presentCol = -1;
  let absentCol = -1;

  headerRow.find("td").each((idx, td) => {
    const label = $(td).text().replace(/\s+/g, " ").trim();
    if (/^date$/i.test(label)) dateCol = idx;
    else if (/^day$/i.test(label)) dayCol = idx;
    else if (/^P\d+$/i.test(label)) periodCols.push(idx);
    else if (/present/i.test(label)) presentCol = idx;
    else if (/absent/i.test(label)) absentCol = idx;
  });

  const detectedPeriodsPerDay = periodCols.length || defaultPeriods;
  const periodsPerDay = resolvePeriodsPerDay(rollNo, periodCols.length || null);
  const days = [];

  headerRow.parent().find("tr").each((_, tr) => {
    const cells = $(tr).children("td");
    if (cells.length < 5) return;
    const slText = $(cells[0]).text().trim();
    if (!/^\d+$/.test(slText)) return;

    const date = $(cells[dateCol]).text().trim();
    const day = $(cells[dayCol]).text().trim();

    const rawPeriods = periodCols.map(colIdx =>
      normalizePeriodMark($(cells[colIdx]).text())
    );
    // Normalize to this student's daily period count (7 for 23/24/25, 8 for 26)
    const periods = Array.from({ length: periodsPerDay }, (_, i) => rawPeriods[i] || "-");

    let presentCount = presentCol >= 0 ? parseInt($(cells[presentCol]).text().trim(), 10) : NaN;
    let absentCount = absentCol >= 0 ? parseInt($(cells[absentCol]).text().trim(), 10) : NaN;
    if (Number.isNaN(presentCount)) presentCount = periods.filter(p => p === "P").length;
    if (Number.isNaN(absentCount)) absentCount = periods.filter(p => p === "A").length;
    const unmarkedCount = periods.filter(p => p === "-").length;

    days.push({
      slNo: parseInt(slText, 10),
      date,
      day,
      periods,
      presentCount,
      absentCount,
      unmarkedCount,
    });
  });

  const todayRow = days.find(d => d.date === todayIST) || null;
  const latestDay = days.length > 0 ? days[days.length - 1] : null;
  const recentDays = days.slice().reverse();

  return {
    semesterStart,
    semesterEnd,
    academicYear,
    reportDate,
    periodsPerDay,
    detectedPeriodsPerDay,
    todayDate: todayIST,
    hasTodayRecord: Boolean(todayRow),
    today: todayRow,
    latestDay,
    recentDays,
  };
}

// ── Roll-Number Fetcher with Session Reuse & Expiry Recovery ─────────────────

async function fetchFromPortalWithSession(rollNo) {
  let cookies = await ensureSession(false);

  const callBoth = async (cookieJar) => {
    const commonHeaders = {
      "Content-Type": "text/plain; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Referer: MAIN_URL,
    };
    const [perfRes, dayRes] = await Promise.all([
      portalFetch(PERFORMANCE_AJAX, {
        method: "POST",
        body: `RollNo=${encodeURIComponent(rollNo)}`,
        headers: commonHeaders,
        cookies: cookieJar,
      }),
      portalFetch(DAYWISE_AJAX, {
        method: "POST",
        body: `rollno=${encodeURIComponent(rollNo)}`,
        headers: commonHeaders,
        cookies: cookieJar,
      }),
    ]);

    const [perfRaw, dayRaw] = await Promise.all([perfRes.text(), dayRes.text()]);
    return { perfRes, dayRes, perfRaw, dayRaw };
  };

  let res = await callBoth(cookies);

  // If the shared portal session expired, transparently re-authenticate once and retry
  if (
    res.perfRes.status === 302 ||
    res.dayRes.status === 302 ||
    isSessionExpiredResponse(res.perfRaw) ||
    isSessionExpiredResponse(res.dayRaw)
  ) {
    cookies = await ensureSession(true);
    res = await callBoth(cookies);
    if (isSessionExpiredResponse(res.perfRaw)) {
      throw { status: 502, message: "College portal session could not be established. Try again." };
    }
  }

  const perfData = parsePerformanceHtml(res.perfRaw, rollNo);
  const daywise = parseDaywiseHtml(res.dayRaw, rollNo);

  return {
    ...perfData,
    daywise,
  };
}

async function lookupAttendance(rawRollNo, forceRefresh = false) {
  const rollNo = rawRollNo.trim().toUpperCase();
  const startedAt = Date.now();

  if (!forceRefresh) {
    const cached = rollCache.get(rollNo);
    if (cached && (Date.now() - cached.cachedAt) < CACHE_TTL_MS) {
      return {
        ...cached.data,
        cached: true,
        responseTimeMs: Math.max(1, Date.now() - startedAt),
      };
    }
  }

  let promise = inflightLookups.get(rollNo);
  if (!promise) {
    promise = fetchFromPortalWithSession(rollNo)
      .then((result) => {
        const payload = {
          ...result,
          fetchedAt: new Date().toISOString(),
        };
        rollCache.set(rollNo, { data: payload, cachedAt: Date.now() });
        return payload;
      })
      .finally(() => {
        inflightLookups.delete(rollNo);
      });
    inflightLookups.set(rollNo, promise);
  }

  const payload = await promise;
  return {
    ...payload,
    cached: false,
    responseTimeMs: Math.max(1, Date.now() - startedAt),
  };
}

// ── Vercel Serverless / Dev Handler ──────────────────────────────────────────

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: "Invalid JSON body." });
  }

  const rawRoll = body?.rollNo ?? body?.studentId;
  const forceRefresh = Boolean(body?.refresh);

  if (!rawRoll || typeof rawRoll !== "string") {
    return res.status(400).json({ error: "Roll number is required." });
  }

  const rollNo = rawRoll.trim().toUpperCase();
  if (rollNo.length < 4 || rollNo.length > 20 || !/^[A-Z0-9-]+$/i.test(rollNo)) {
    return res.status(400).json({ error: "Please enter a valid roll number (e.g. 26L31A05DJ)." });
  }

  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ?? "unknown";
  if (rateCheck(ipHits, ip, IP_LIMIT)) {
    return res.status(429).json({ error: "Too many requests. Please wait a minute." });
  }
  if (rateCheck(rollHits, rollNo, ROLL_LIMIT)) {
    return res.status(429).json({ error: "Too many lookups for this roll number. Please wait." });
  }

  try {
    if (rollNo.slice(2, 4) === "NU") {
      if (!/^[A-Z0-9]{2}NU[A-Z0-9]{6}$/.test(rollNo)) {
        return res.status(400).json({ error: "NSRIT roll numbers have 10 characters with NU in positions 3 and 4." });
      }
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
        return res.status(403).json({ error: "Open Attendance Tracker to sign in." });
      }
      const data = await lookupNsrit(rollNo, body.password, forceRefresh);
      return res.status(200).json(data);
    }
    const data = await lookupAttendance(rollNo, forceRefresh);
    return res.status(200).json(data);
  } catch (err) {
    if (err && err.status) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.needsPassword ? { needsPassword: true } : {}),
      });
    }
    if (err?.name === "AbortError" || err?.name === "TimeoutError") {
      return res.status(504).json({ error: "The college portal timed out. Please try again." });
    }
    return res.status(502).json({ error: "Could not reach the college portal. Try again later." });
  }
}
