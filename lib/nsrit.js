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

// Discovered ASHX paths (auto-refreshed via page discovery on 404 or non-AJAX reply).
let profileAshx = '/nsrit/ajax/StudentProfile,App_Web_studentprofile.aspx.a2a1b31c.ashx';
let timetableAshx = '/nsrit/ajax/Academics_TimeTableReport,App_Web_timetablereport.aspx.a2a1b31c.ashx';

// Short-lived per-process caches (keyed by runtime HMAC of rollNo + password).
const CACHE_TTL_MS = 2 * 60 * 1000;
const TIMETABLE_TTL_MS = 30 * 60 * 1000;
const CALENDAR_TTL_MS = 6 * 60 * 60 * 1000;
const LOGIN_FIELDS_TTL_MS = 15 * 60 * 1000;
const CACHE_KEY = crypto.randomBytes(32);
const nsritCache = new Map();
const timetableCache = new Map();
let calendarCache = null;
let loginFieldsCache = null;
const inflightNsrit = new Map();

function makeCacheId(rollNo, password) {
  return crypto.createHmac('sha256', CACHE_KEY).update(rollNo + '\0' + password).digest('hex');
}

const portalError = () => Object.assign(new Error('NSRIT could not load your attendance report. Please try again.'), { status: 502 });
const signInError = (usedDefault) => Object.assign(new Error(
  usedDefault
    ? 'Please enter your NSRIT portal password.'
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

    const loadLoginFields = async () => {
      if (loginFieldsCache && Date.now() - loginFieldsCache.cachedAt < LOGIN_FIELDS_TTL_MS) {
        return { fields: loginFieldsCache.fields, usedCache: true };
      }
      const res = await request(LOGIN);
      if (!res.ok) throw portalError();
      const login = load(await res.text());
      if (!login('#txtId2').length || !login('#txtPwd2').length || !login('#imgBtn2').length) throw portalError();
      const entries = [];
      login('#form1 input[type=hidden][name]').each((_, el) => entries.push([el.attribs.name, el.attribs.value || '']));
      if (!res.headers.getSetCookie().length) {
        loginFieldsCache = { fields: entries, cachedAt: Date.now() };
      }
      return { fields: entries, usedCache: false };
    };

    const submitLogin = entries => {
      const fields = new URLSearchParams();
      for (const [key, value] of entries) fields.set(key, value);
      fields.set('txtId2', rollNo);
      fields.set('txtPwd2', attemptPassword);
      fields.set('imgBtn2.x', '10');
      fields.set('imgBtn2.y', '10');
      return request(LOGIN, { method: 'POST', body: fields, headers: { Referer: LOGIN } });
    };

    let { fields: hiddenEntries, usedCache } = await loadLoginFields();
    let signedIn = await submitLogin(hiddenEntries);
    let signedInText = signedIn.status === 200 ? await signedIn.text() : '';
    if (usedCache && signedIn.status !== 302 && !(signedIn.status === 200 && load(signedInText)('#txtPwd2').length)) {
      loginFieldsCache = null;
      jar.clear();
      ({ fields: hiddenEntries } = await loadLoginFields());
      signedIn = await submitLogin(hiddenEntries);
      signedInText = signedIn.status === 200 ? await signedIn.text() : '';
    }
    if (signedIn.status === 200 && load(signedInText)('#txtPwd2').length) {
      nsritCache.delete(cacheId);
      throw signInError(usedDefaultPassword);
    }
    if (signedIn.status !== 302 || new URL(signedIn.headers.get('location') || '', LOGIN).href.toLowerCase() !== MASTER.toLowerCase()) throw portalError();

    const fetchProfileAjax = async () => {
      const callAjax = async src => {
        const ep = new URL(src, BASE);
        ep.searchParams.set('_method', 'ShowStudentProfileNew');
        ep.searchParams.set('_session', 'r');
        const res = await request(ep, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain; charset=UTF-8', Referer: PROFILE },
          body: 'RollNo=' + rollNo + '\nisImageDisplay=false',
        });
        if (!res.ok) return { ok: false, status: res.status, text: '' };
        return { ok: true, status: res.status, text: await res.text() };
      };

      let reply = await callAjax(profileAshx);
      if (!reply.ok || !reply.text.includes('cellBorder')) {
        const profile = await page(PROFILE, MASTER);
        const owner = String(profile('input[id$="_txtRollNo"]').val() || '').trim().toUpperCase();
        if (owner !== rollNo) throw portalError();
        const discovered = profile('script[src]').map((_, el) => el.attribs.src).get()
          .find(src => /^\/nsrit\/ajax\/StudentProfile,App_Web_studentprofile\.aspx\.[\da-z]+\.ashx$/i.test(src));
        if (!discovered) throw portalError();
        profileAshx = discovered;
        reply = await callAjax(discovered);
      }
      if (!reply.ok) throw portalError();
      return reply.text;
    };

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

    const cachedCal = calendarCache && (Date.now() - calendarCache.cachedAt < CALENDAR_TTL_MS) ? calendarCache.data : null;
    const calendarPromise = cachedCal
      ? Promise.resolve(cachedCal)
      : request(CALENDAR, { headers: { Referer: MASTER }, signal: AbortSignal.timeout(8_000) })
          .then(async res => {
            const cal = res.ok ? readAcademicCalendar(await res.text()) : null;
            if (cal) calendarCache = { data: cal, cachedAt: Date.now() };
            return cal;
          }).catch(() => null);

    const ttHit = timetableCache.get(cacheId);
    const cachedTt = ttHit && (Date.now() - ttHit.cachedAt < TIMETABLE_TTL_MS) ? ttHit.data : null;
    const timetablePromise = cachedTt
      ? Promise.resolve(cachedTt)
      : (async () => {
          try {
            const callTt = async src => {
              const ep = new URL(src, BASE);
              ep.searchParams.set('_method', 'getTimeTableReport');
              ep.searchParams.set('_session', 'r');
              return request(ep, {
                method: 'POST',
                headers: { Referer: TIMETABLE },
                signal: AbortSignal.timeout(8_000),
              });
            };
            let ttRes = await callTt(timetableAshx);
            let parsed = ttRes.ok ? readTimeTable(await ttRes.text()) : null;
            if (!parsed) {
              const ttDoc = await page(TIMETABLE, MASTER);
              const discovered = ttDoc('script[src]').map((_, el) => el.attribs.src).get()
                .find(src => /^\/nsrit\/ajax\/Academics_TimeTableReport,App_Web_timetablereport\.aspx\.[\da-z]+\.ashx$/i.test(src));
              if (discovered) {
                timetableAshx = discovered;
                ttRes = await callTt(discovered);
                parsed = ttRes.ok ? readTimeTable(await ttRes.text()) : null;
              }
            }
            if (parsed) {
              if (timetableCache.size > 100) timetableCache.clear();
              timetableCache.set(cacheId, { data: parsed, cachedAt: Date.now() });
            }
            return parsed;
          } catch {
            return null;
          }
        })();

    const [rawProfileText, registerHtml, calendar, timetable] = await Promise.all([
      fetchProfileAjax(),
      fetchRegister(),
      calendarPromise,
      timetablePromise,
    ]);

    const html = rawProfileText.trim().replace(/^'|'$/g, '').replace(/\\(['"])/g, '$1').replace(/\\r\\n|\\n/g, '\n');
    const $ = load(html);
    const matchesStudent = $('td').toArray().some(td => $(td).text().trim().toUpperCase() === rollNo);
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
      ['rollno', 'parsedRoll'],
      ['roll no', 'parsedRoll'],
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
    if (metadata.parsedRoll && metadata.parsedRoll.toUpperCase() !== rollNo) throw portalError();
    delete metadata.parsedRoll;

    const daywise = registerHtml ? readRegister(registerHtml, rollNo, calendar, timetable) : null;
    const data = {
      college: 'NSRIT',
      usedDefaultPassword,
      rollNo,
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
