import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { parseAttendanceRows } from '../public/nsrit-report.mjs';

const BASE = 'https://www.webprosindia.com/nsrit/';
const LOGIN = BASE + 'Default.aspx';
const MASTER = BASE + 'StudentMaster.aspx';
const PROFILE = BASE + 'Academics/StudentProfile.aspx';
// Students who still use the shared initial password can import their own report.
const INITIAL_PASSWORD_DIGEST = '00848db3cdba440aa69503eef4e24d9ed78e8bb07084612174273f8e33920269';
const portalError = () => Object.assign(new Error('NSRIT could not load your attendance report. Try again or paste your report.'), { status: 502 });
const signInError = () => Object.assign(new Error('NSRIT did not accept the login. Enter your current student password.'), { status: 401 });

export async function lookupNsrit(rollNo, password) {
  if (typeof password !== 'string' || !password || password.length > 256) throw signInError();
  if (createHash('sha256').update(password.trim().toLowerCase()).digest('hex') === INITIAL_PASSWORD_DIGEST) {
    throw Object.assign(new Error('For a shared initial password, open Student Login and paste your attendance table below.'), { status: 422 });
  }
  // A fresh, private cookie jar for this one login. Nothing is cached by roll.
  const jar = new Map();
  const signal = AbortSignal.timeout(22_000);
  async function request(url, options = {}) {
    const cookie = [...jar].map(([key, value]) => key + '=' + value).join('; ');
    const res = await fetch(url, {
      ...options, signal, redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0', ...(cookie && { Cookie: cookie }), ...options.headers },
    });
    for (const header of res.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0];
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return res;
  }
  async function page(url) {
    const res = await request(url);
    if (!res.ok) throw portalError();
    return load(await res.text());
  }

  const login = await page(LOGIN);
  if (!login('#txtId2').length || !login('#txtPwd2').length || !login('#imgBtn2').length) throw portalError();
  const fields = new URLSearchParams();
  login('#form1 input[type=hidden][name]').each((_, el) => fields.set(el.attribs.name, el.attribs.value || ''));
  fields.set('txtId2', rollNo);
  fields.set('txtPwd2', password);
  fields.set('imgBtn2.x', '10');
  fields.set('imgBtn2.y', '10');
  const signedIn = await request(LOGIN, { method: 'POST', body: fields, headers: { Referer: LOGIN } });
  if (signedIn.status === 200 && load(await signedIn.text())('#txtPwd2').length) throw signInError();
  if (signedIn.status !== 302 || new URL(signedIn.headers.get('location') || '', LOGIN).href.toLowerCase() !== MASTER.toLowerCase()) throw portalError();

  const master = await page(MASTER);
  if (!master('iframe[name=capIframe],iframe#capIframe').length) throw portalError();
  const profile = await page(PROFILE);
  const owner = String(profile('input[id$="_txtRollNo"]').val() || '').trim().toUpperCase();
  if (owner !== rollNo) throw portalError();
  const scriptSrc = profile('script[src]').map((_, el) => el.attribs.src).get()
    .find(src => /^\/nsrit\/ajax\/StudentProfile,App_Web_studentprofile\.aspx\.[\da-z]+\.ashx$/i.test(src));
  if (!scriptSrc) throw portalError();
  const endpoint = new URL(scriptSrc, BASE);
  endpoint.searchParams.set('_method', 'ShowStudentProfileNew');
  endpoint.searchParams.set('_session', 'rw');
  const result = await request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'text/plain; charset=UTF-8', Referer: PROFILE },
    body: 'RollNo=' + owner + '\nisImageDisplay=false',
  });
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
  return { college: 'NSRIT', rollNo: owner, ...reports[0], fetchedAt: new Date().toISOString() };
}
