import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/attendance.js';
import { parseAttendanceRows } from '../lib/nsrit-report.js';
import { readAcademicCalendar, readRegister, readTimeTable } from '../lib/nsrit-register.js';

const nsritRoll = '00NU000000';
const table = [
  ['Sl.No.', 'Subject', 'Held', 'Attend', '%'],
  ['1', 'Workshop', '2', '1', '50'],
  ['2', 'Mathematics', '18', '18', '100'],
  ['Total', '20', '19', '95'],
];
const reportHtml = '<table class="cellBorder">' + table.map(row =>
  '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</table>';

const calendarHtml = '<table><tr><td>1</td><td>31/08/2026</td><td>02/01/2027</td><td>Sem 1</td></tr></table>';
const timetableHtml = `'<table><tr><td>Day of week</td><td>Period 1</td><td>Period 2</td><td>Period 3</td><td>Lunch</td><td>Period 4</td><td>Period 5</td><td>Period 6</td><td>Period 7</td></tr>'
  + '<tr><td>Mon</td><td>Lab\\\\Lab</td><td>Lab\\\\Lab</td><td>Maths</td><td></td><td>Physics</td><td>English</td><td>CS</td><td>Club</td></tr>'
  + '<tr><td>Tue</td><td>Maths</td><td>Physics</td><td>Lab</td><td></td><td>English</td><td>CS</td><td>Club</td><td>Sports</td></tr></table>'`;
const register = '<table><tr><td class="reportData2">:&nbsp;' + nsritRoll + '</td></tr></table>' +
  '<table><tr><td>Sl.No</td><td>Subject</td><td>07/12</td><td>08/12</td><td>Atted/Held</td></tr>' +
  '<tr><td>1</td><td>Lab</td><td>P&nbsp;P</td><td>A</td><td>2/3</td></tr>' +
  '<tr><td>2</td><td>Maths</td><td>-</td><td>P</td><td>1/1</td></tr></table>';

test('NSRIT Academic Register maps marks into 7-period VIIT format', () => {
  const cal = readAcademicCalendar(calendarHtml);
  const tt = readTimeTable(timetableHtml);
  assert.deepEqual(cal, { semesterStart: '31/08/2026', semesterEnd: '02/01/2027' });
  const dw = readRegister(register, nsritRoll, cal, tt);
  assert.equal(dw.periodsPerDay, 7);
  assert.equal(dw.semesterEnd, '02/01/2027');
  assert.deepEqual(dw.recentDays.map(d => [d.date, d.day, d.presentCount, d.absentCount, d.unmarkedCount]), [
    ['08/12/2026', 'Tue', 1, 1, 5],
    ['07/12/2026', 'Mon', 2, 0, 5],
  ]);
  // 08/12 (Tue): Maths=P1 (P), Lab=P3 (A)
  assert.deepEqual(dw.recentDays[0].periods, ['P', '-', 'A', '-', '-', '-', '-']);
  // 07/12 (Mon): Lab=P1,P2 (P,P)
  assert.deepEqual(dw.recentDays[1].periods, ['P', 'P', '-', '-', '-', '-', '-']);
  assert.equal(readRegister(register, 'DIFFERENT'), null);
  assert.equal(readRegister(register.replace('P&nbsp;P','?'), nsritRoll), null);
});

async function post(body) {
  const res = {
    setHeader() {}, status(code) { this.code = code; return this; },
    json(data) { return { status: this.code, data }; },
  };
  return handler({ method: 'POST', headers: {}, body }, res);
}

test('NSRIT attendance table parser reads portal totals and rejects partial tables', () => {
  const report = parseAttendanceRows(table);
  assert.deepEqual(report.overall, { total: 20, attended: 19, percentage: 95 });
  assert.equal(report.subjects.length, 2);
  assert.throws(() => parseAttendanceRows(table.slice(0, 2)));
  assert.throws(() => parseAttendanceRows([table[0], ['1', 'Workshop', '2', '9', '50'], table[2], table[3]]));
});

test('NSRIT tries default password webcap first and prompts on rejection', async t => {
  let owner = nsritRoll;
  let reportOwner = nsritRoll;
  let acceptedPassword = 'webcap';
  let activeAshx = 'a2a1b31c.ashx';
  let sendInitCookie = true;
  let expectedViewState = 'v1';
  let loginGets = 0;
  let reportRequests = 0;
  let profilePageRequests = 0;
  let timetablePageRequests = 0;
  let loginAttempts = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname;
    assert.ok(path.startsWith('/nsrit/'));
    if (path.endsWith('/Default.aspx') && options.method !== 'POST') {
      loginGets++;
      const headers = sendInitCookie ? { 'Set-Cookie': 'init=fixture' } : {};
      return new Response('<form id=form1><input type=hidden name="__VIEWSTATE" value="' + expectedViewState + '"><input id=txtId2><input id=txtPwd2><input id=imgBtn2></form>', { headers });
    }
    if (path.endsWith('/Default.aspx')) {
      loginAttempts++;
      assert.equal(options.body.get('txtId2'), nsritRoll);
      if (sendInitCookie) assert.equal(options.headers.Cookie, 'init=fixture');
      if (options.body.get('__VIEWSTATE') !== expectedViewState) return new Response('ViewState Error', { status: 500 });
      if (options.body.get('txtPwd2') !== acceptedPassword) return new Response('<input id=txtPwd2>');
      return new Response(null, { status: 302, headers: { Location: '/nsrit/StudentMaster.aspx', 'Set-Cookie': 'account=test' } });
    }
    assert.match(options.headers.Cookie, /account=test/);
    if (path.endsWith('/StudentProfile.aspx')) {
      profilePageRequests++;
      return new Response('<input id="student_txtRollNo" value="' + owner + '"><script src="/nsrit/ajax/StudentProfile,App_Web_studentprofile.aspx.' + activeAshx + '"></script>');
    }
    if (path.endsWith('/studentacadamicregister.aspx')) return new Response(register);
    if (path.endsWith('/AcademicCalenderReport.aspx')) return new Response(calendarHtml);
    if (path.endsWith('/TimeTableReport.aspx')) {
      timetablePageRequests++;
      return new Response('<script src="/nsrit/ajax/Academics_TimeTableReport,App_Web_timetablereport.aspx.' + activeAshx + '"></script>');
    }
    if (path.includes('Academics_TimeTableReport')) {
      assert.equal(parsedUrl.searchParams.get('_session'), 'r');
      if (!path.endsWith('.' + activeAshx)) return new Response('Not Found', { status: 404 });
      return new Response(timetableHtml);
    }
    if (path.includes('StudentProfile,App_Web_studentprofile')) {
      assert.equal(parsedUrl.searchParams.get('_session'), 'r');
      if (!path.endsWith('.' + activeAshx)) return new Response('Not Found', { status: 404 });
      reportRequests++;
      assert.equal(options.body, 'RollNo=' + nsritRoll + '\nisImageDisplay=false');
      return new Response('<table><tr><td>' + reportOwner + '</td></tr></table>' + reportHtml);
    }
    throw new Error('Unexpected NSRIT URL: ' + parsedUrl.pathname);
  });

  // Invalid roll format fails before touching portal
  assert.equal((await post({ rollNo: '00NU000' })).status, 400);
  assert.equal(fetchMock.mock.callCount(), 0);

  // Default password webcap works automatically on 3-hop _session=r fast path (no extra page GETs)
  const defaultResult = await post({ rollNo: nsritRoll.toLowerCase() });
  assert.equal(defaultResult.status, 200);
  assert.equal(defaultResult.data.college, 'NSRIT');
  assert.equal(defaultResult.data.usedDefaultPassword, true);
  assert.equal(defaultResult.data.overall.percentage, 95);
  assert.equal(defaultResult.data.subjects.length, 2);
  assert.equal(defaultResult.data.daywise.periodsPerDay, 7);
  assert.equal(defaultResult.data.daywise.recentDays.length, 2);
  assert.equal(defaultResult.data.daywise.semesterEnd, '02/01/2027');
  assert.equal(profilePageRequests, 0);
  assert.equal(timetablePageRequests, 0);
  assert.equal(reportRequests, 1);

  // If student changed password, omitted password fails with 401 + needsPassword (bypassing webcap cache via refresh)
  acceptedPassword = 'fixture-password';
  const rejectedDefault = await post({ rollNo: nsritRoll, refresh: true });
  assert.equal(rejectedDefault.status, 401);
  assert.equal(rejectedDefault.data.needsPassword, true);

  // When cached .ashx hash rotates (404), fallback checks StudentProfile.aspx ownership and rejects mismatched owner before calling discovered .ashx
  activeAshx = 'fixture.ashx';
  owner = 'DIFFERENT';
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password' })).status, 502);
  assert.equal(profilePageRequests, 1);
  assert.equal(reportRequests, 1);

  // Supplying matching owner completes discovery, saves new .ashx, and caches only for matching password
  owner = nsritRoll;
  const customResult = await post({ rollNo: nsritRoll, password: 'fixture-password' });
  assert.equal(customResult.status, 200);
  assert.equal(customResult.data.usedDefaultPassword, false);
  assert.equal(customResult.data.cached, false);
  assert.equal(profilePageRequests, 2);
  assert.equal(reportRequests, 2);
  const callsBeforeCache = fetchMock.mock.callCount();
  const cachedResult = await post({ rollNo: nsritRoll, password: 'fixture-password' });
  assert.equal(cachedResult.status, 200);
  assert.equal(cachedResult.data.cached, true);
  assert.equal(fetchMock.mock.callCount(), callsBeforeCache);
  assert.equal((await post({ rollNo: nsritRoll, password: 'wrong-password' })).status, 401);
  assert.equal(loginAttempts, 5);

  // Subsequent refresh uses newly discovered .fixture.ashx directly (no page GETs) and rejects mismatched report table owner
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password', refresh: true })).status, 200);
  assert.equal(profilePageRequests, 2);
  assert.equal(reportRequests, 3);
  reportOwner = 'DIFFERENT';
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password', refresh: true })).status, 502);
  assert.equal(reportRequests, 4);

  // Cookie-less Default.aspx caches login hidden fields (2-hop path) and self-heals on ViewState mismatch
  reportOwner = nsritRoll;
  sendInitCookie = false;
  const getsBeforeCache = loginGets;
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password', refresh: true })).status, 200);
  assert.equal(loginGets, getsBeforeCache + 1);
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password', refresh: true })).status, 200);
  assert.equal(loginGets, getsBeforeCache + 1);
  expectedViewState = 'v2';
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password', refresh: true })).status, 200);
  assert.equal(loginGets, getsBeforeCache + 2);
});

test('Vignan keeps its roll-only lookup, shared session, cache and daily period counts', async t => {
  const originalId = process.env.WEBPROS_EMP_ID;
  const originalPassword = process.env.WEBPROS_EMP_PASSWORD;
  process.env.WEBPROS_EMP_ID = 'fixture';
  process.env.WEBPROS_EMP_PASSWORD = 'fixture';
  t.after(() => {
    for (const [key, value] of [['WEBPROS_EMP_ID', originalId], ['WEBPROS_EMP_PASSWORD', originalPassword]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let logins = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url);
    assert.ok(target.pathname.startsWith('/vignanit/'));
    if (target.pathname.endsWith('/Default.aspx')) {
      if (options.method === 'GET') return new Response('<input name="__VIEWSTATE" value="fixture">');
      logins++;
      return new Response(null, { status: 302, headers: { Location: 'main.aspx', 'Set-Cookie': 'session=test' } });
    }
    if (target.searchParams.get('_method') === 'ShowPerformance') return new Response(reportHtml);
    return new Response('<table></table>');
  });
  for (const [rollNo, periods] of [['25L3TEST00', 7], ['26L3TEST00', 8]]) {
    const result = await post({ rollNo });
    assert.equal(result.status, 200);
    assert.equal(result.data.daywise.periodsPerDay, periods);
    assert.equal(result.data.overall.percentage, 95);
    const calls = fetchMock.mock.callCount();
    assert.equal((await post({ rollNo })).data.cached, true);
    assert.equal(fetchMock.mock.callCount(), calls);
  }
  assert.equal(logins, 1);
});
