import { load } from 'cheerio';
import { parseAttendanceRows } from '../public/nsrit-report.mjs';
import { readAcademicCalendar, readRegister } from './nsrit-register.js';

const BASE = 'https://www.webprosindia.com/nsrit/';
const LOGIN = BASE + 'Default.aspx';
const MASTER = BASE + 'StudentMaster.aspx';
const PROFILE = BASE + 'Academics/StudentProfile.aspx';
const REGISTER = BASE + 'Academics/studentacadamicregister.aspx';
const CALENDAR = BASE + 'Academics/AcademicCalenderReport.aspx';
const DEFAULT_PASSWORD = 'webcap';

const portalError = () => Object.assign(new Error('NSRIT could not load your attendance report. Try again or paste your report.'), { status: 502 });
const signInError = (usedDefault) => Object.assign(new Error(
  usedDefault
    ? 'Default password (webcap) was not accepted. Enter your NSRIT portal password.'
    : 'NSRIT did not accept that password. Please check and try again.'
), { status: 401, needsPassword: true });

export async function lookupNsrit(rollNo, password) {
  const started = Date.now();
  const hasCustom = typeof password === 'string' && password.length > 0;
  if (password !== undefined && password !== null && typeof password !== 'string') throw signInError(false);
  if (hasCustom && password.length > 256) throw signInError(false);
  const attemptPassword = hasCustom ? password : DEFAULT_PASSWORD;
  const usedDefaultPassword = attemptPassword.trim().toLowerCase() === DEFAULT_PASSWORD;

  // A fresh, private cookie jar for this one login. Nothing is cached on the server by roll.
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
  if (signedIn.status === 200 && load(await signedIn.text())('#txtPwd2').length) throw signInError(usedDefaultPassword);
  if (signedIn.status !== 302 || new URL(signedIn.headers.get('location') || '', LOGIN).href.toLowerCase() !== MASTER.toLowerCase()) throw portalError();

  // Fetch profile, daily register, and academic calendar in parallel right after login.
  const profilePromise = page(PROFILE, MASTER);
  const registerPromise = request(REGISTER, {
    headers: { Referer: MASTER }, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  }).then(async res => (res.ok ? await res.text() : null)).catch(() => null);
  const calendarPromise = request(CALENDAR, {
    headers: { Referer: MASTER }, signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
  }).then(async res => (res.ok ? readAcademicCalendar(await res.text()) : null)).catch(() => null);

  const profile = await profilePromise;
  const owner = String(profile('input[id$="_txtRollNo"]').val() || '').trim().toUpperCase();
  if (owner !== rollNo) throw portalError();
  const scriptSrc = profile('script[src]').map((_, el) => el.attribs.src).get()
    .find(src => /^\/nsrit\/ajax\/StudentProfile,App_Web_studentprofile\.aspx\.[\da-z]+\.ashx$/i.test(src));
  if (!scriptSrc) throw portalError();

  const endpoint = new URL(scriptSrc, BASE);
  endpoint.searchParams.set('_method', 'ShowStudentProfileNew');
  endpoint.searchParams.set('_session', 'rw');
  const [result, registerHtml, calendar] = await Promise.all([
    request(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'text/plain; charset=UTF-8', Referer: PROFILE },
      body: 'RollNo=' + owner + '\nisImageDisplay=false',
    }),
    registerPromise,
    calendarPromise,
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
  const daywise = registerHtml ? readRegister(registerHtml, owner, calendar) : null;
  return {
    college: 'NSRIT',
    usedDefaultPassword,
    rollNo: owner,
    ...metadata,
    ...reports[0],
    daywise,
    fetchedAt: new Date().toISOString(),
    responseTimeMs: Date.now() - started,
  };
}
