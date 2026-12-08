import crypto from 'node:crypto';
import { load } from 'cheerio';
import { parseAttendanceRows } from './nsrit-report.js';
import { readAcademicCalendar, readRegister, readTimeTable } from './nsrit-register.js';

const BASE = 'https://www.webprosindia.com/nsrit/';
const LOGIN = BASE + 'Default.aspx';
const MASTER = BASE + 'StudentMaster.aspx';
const PROFILE = BASE + 'Academics/StudentProfile.aspx';
const REGISTER = BASE + 'Academics/studentacadamicregister.aspx';
const CALENDAR = BASE + 'Academics/AcademicCalenderReport.aspx';
const TIMETABLE = BASE + 'Academics/TimeTableReport.aspx';
const DEFAULT_PASSWORD = 'webcap';

// Short-lived per-process cache keyed by HMAC(rollNo + password) so repeat lookups are instant
// while never sharing cached data across mismatched passwords.
const CACHE_TTL_MS = 2 * 60 * 1000;
const CACHE_KEY = crypto.randomBytes(32);
const nsritCache = new Map();
const inflightNsrit = new Map();

function makeCacheId(rollNo, password) {
  return crypto.createHmac('sha256', CACHE_KEY).update(rollNo + '\0' + password).digest('hex');
}

const portalError = () => Object.assign(new Error('NSRIT could not load your attendance report. Please try again.'), { status: 502 });
const signInError = (usedDefault) => Object.assign(new Error(
  usedDefault
    ? 'Default password (webcap) was not accepted. Enter your NSRIT portal password.'
    : 'NSRIT did not accept that password. Please check and try again.'
), { status: 401, needsPassword: true });

export async function lookupNsrit(rollNo, password, forceRefresh = false) {
  const started = Date.now();
  const hasCustom = typeof password === 'string' && password.length > 0;
  if (password !== undefined && password !== null && typeof password !== 'string') throw signInError(false);
  if (hasCustom && password.length > 256) throw signInError(false);
  const attemptPassword = hasCustom ? password : DEFAULT_PASSWORD;
  const usedDefaultPassword = attemptPassword.trim().toLowerCase() === DEFAULT_PASSWORD;
  const cacheId = makeCacheId(rollNo, attemptPassword);

  if (!forceRefresh) {
    const hit = nsritCache.get(cacheId);
    if (hit && Date.now() - hit.cachedAt < CACHE_TTL_MS) {
      return { ...hit.data, cached: true, responseTimeMs: Math.max(1, Date.now() - started) };
    }
    if (inflightNsrit.has(cacheId)) {
      const payload = await inflightNsrit.get(cacheId);
      return { ...payload, cached: false, responseTimeMs: Math.max(1, Date.now() - started) };
    }
  }

  const run = (async () => {
    // A fresh, private cookie jar for this login.
    const jar = new Map();
    const signal = AbortSignal.timeout(22_000);
    async function request(url, options = {}) {
      const cookie = [...jar].map(([key, value]) => key + '=' + value).join('; ');
      const res = await fetch(url, {
        signal, ...options, redirect: 'manual',
        headers: { 'User-Agent': 'Mozilla/5.0', ...(cookie && { Cookie: cookie }), ...options.headers },
      });
      for (const header of res.headers.getSetCookie()) {
        const pair = header.split(';', 1)[0];
        const eq = pair.indexOf('=');
        if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
      return res;
    }
    async function page(url, referer) {
      const res = await request(url, referer ? { headers: { Referer: referer } } : {});
      if (!res.ok) throw portalError();
      return load(await res.text());
    }

    const login = await page(LOGIN);
    if (!login('#txtId2').length || !login('#txtPwd2').length || !login('#imgBtn2').length) throw portalError();
    const fields = new URLSearchParams();
    login('#form1 input[type=hidden][name]').each((_, el) => fields.set(el.attribs.name, el.attribs.value || ''));
    fields.set('txtId2', rollNo);
    fields.set('txtPwd2', attemptPassword);
    fields.set('imgBtn2.x', '10');
    fields.set('imgBtn2.y', '10');
    const signedIn = await request(LOGIN, { method: 'POST', body: fields, headers: { Referer: LOGIN } });
    if (signedIn.status === 200 && load(await signedIn.text())('#txtPwd2').length) {
      nsritCache.delete(cacheId);
      throw signInError(usedDefaultPassword);
    }
    if (signedIn.status !== 302 || new URL(signedIn.headers.get('location') || '', LOGIN).href.toLowerCase() !== MASTER.toLowerCase()) throw portalError();

    // Fetch profile and academic register first (avoids 4-way ASP.NET session contention).
    const profilePromise = page(PROFILE, MASTER);
    const fetchRegister = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await request(REGISTER, {
            headers: { Referer: MASTER },
            signal: AbortSignal.timeout(12_000),
          });
          if (res.ok) {
            const text = await res.text();
            if (text && text.includes('Subject')) return text;
          }
          if (attempt === 0) await request(MASTER, { headers: { Referer: LOGIN } }).catch(() => null);
        } catch {
          if (attempt === 1) return null;
        }
      }
      return null;
    };
    const registerPromise = fetchRegister();

    const profile = await profilePromise;
    const owner = String(profile('input[id$="_txtRollNo"]').val() || '').trim().toUpperCase();
    if (owner !== rollNo) throw portalError();
    const scriptSrc = profile('script[src]').map((_, el) => el.attribs.src).get()
      .find(src => /^\/nsrit\/ajax\/StudentProfile,App_Web_studentprofile\.aspx\.[\da-z]+\.ashx$/i.test(src));
    if (!scriptSrc) throw portalError();

    const endpoint = new URL(scriptSrc, BASE);
    endpoint.searchParams.set('_method', 'ShowStudentProfileNew');
    endpoint.searchParams.set('_session', 'rw');
    const calendarPromise = request(CALENDAR, {
      headers: { Referer: MASTER }, signal: AbortSignal.timeout(8_000),
    }).then(async res => (res.ok ? readAcademicCalendar(await res.text()) : null)).catch(() => null);
    const timetablePromise = (async () => {
      try {
        const ttDoc = await page(TIMETABLE, MASTER);
        const ttSrc = ttDoc('script[src]').map((_, el) => el.attribs.src).get()
          .find(src => /^\/nsrit\/ajax\/Academics_TimeTableReport,App_Web_timetablereport\.aspx\.[\da-z]+\.ashx$/i.test(src));
        if (!ttSrc) return null;
        const ttEndpoint = new URL(ttSrc, BASE);
        ttEndpoint.searchParams.set('_method', 'getTimeTableReport');
        ttEndpoint.searchParams.set('_session', 'rw');
        const ttRes = await request(ttEndpoint, {
          method: 'POST',
          headers: { Referer: TIMETABLE },
          signal: AbortSignal.timeout(8_000),
        });
        return ttRes.ok ? readTimeTable(await ttRes.text()) : null;
      } catch {
        return null;
      }
    })();

    const [result, registerHtml, calendar, timetable] = await Promise.all([
      request(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'text/plain; charset=UTF-8', Referer: PROFILE },
        body: 'RollNo=' + owner + '\nisImageDisplay=false',
      }),
      registerPromise,
      calendarPromise,
      timetablePromise,
    ]);
    if (!result.ok) throw portalError();
    const html = (await result.text()).trim().replace(/^'|'$/g, '').replace(/\\(['"])/g, '$1').replace(/\\r\\n|\\n/g, '\n');
    const $ = load(html);
    const matchesStudent = $('td').toArray().some(td => $(td).text().trim().toUpperCase() === owner);
    if (!matchesStudent) throw portalError();
    const reports = [];
    for (const table of $('table.cellBorder').toArray()) {
      const rows = $(table).find('tr').toArray().filter(tr => $(tr).closest('table')[0] === table)
        .map(tr => $(tr).children('th,td').toArray().map(td => $(td).text().replace(/\s+/g, ' ').trim()));
      try {
        const report = parseAttendanceRows(rows);
        if (report) reports.push(report);
      } catch { throw portalError(); }
    }
    if (reports.length !== 1) throw portalError();
    const metadata = {};
    const labels = new Map([
      ['name', 'studentName'],
      ['student name', 'studentName'],
      ['semester', 'semester'],
      ['course', 'course'],
      ['branch', 'branch'],
    ]);
    for (const td of $('td').toArray()) {
      if ($(td).children('table').length) continue;
      const key = labels.get($(td).text().trim().replace(/\s*:$/, '').toLowerCase());
      if (!key || metadata[key]) continue;
      const values = $(td).nextAll('td').slice(0, 2).toArray().map(el => $(el).text().trim().replace(/^:\s*/, ''));
      const value = values.find(Boolean);
      if (value && value.length <= 100) metadata[key] = value;
    }
    const daywise = registerHtml ? readRegister(registerHtml, owner, calendar, timetable) : null;
    const data = {
      college: 'NSRIT',
      usedDefaultPassword,
      rollNo: owner,
      ...metadata,
      ...reports[0],
      daywise,
      fetchedAt: new Date().toISOString(),
    };
    if (daywise) {
      if (nsritCache.size > 100) nsritCache.clear();
      nsritCache.set(cacheId, { data, cachedAt: Date.now() });
    }
    return data;
  })().finally(() => {
    inflightNsrit.delete(cacheId);
  });

  inflightNsrit.set(cacheId, run);
  const payload = await run;
  return {
    ...payload,
    cached: false,
    responseTimeMs: Math.max(1, Date.now() - started),
  };
}
