import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/attendance.js';
import { parsePastedReport } from '../public/nsrit-report.mjs';

const nsritRoll = '00NU000000';
const table = [
  ['Sl.No.', 'Subject', 'Held', 'Attend', '%'],
  ['1', 'Workshop', '2', '1', '50'],
  ['2', 'Mathematics', '18', '18', '100'],
  ['Total', '20', '19', '95'],
];
const reportHtml = '<table class="cellBorder">' + table.map(row =>
  '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</table>';

async function post(body) {
  const res = {
    setHeader() {}, status(code) { this.code = code; return this; },
    json(data) { return { status: this.code, data }; },
  };
  return handler({ method: 'POST', headers: {}, body }, res);
}

test('pasted report uses portal totals and rejects a partial table', () => {
  const text = table.map(row => row.join('\t')).join('\n');
  const report = parsePastedReport(text);
  assert.deepEqual(report.overall, { total: 20, attended: 19, percentage: 95 });
  assert.equal(report.subjects.length, 2);
  assert.throws(() => parsePastedReport(text.split('\n').slice(0, 2).join('\n')));
  assert.throws(() => parsePastedReport(text.replace('2\t1\t50', '2\t9\t50')));
});

test('each NSRIT lookup authenticates its own student before fetching the report', async t => {
  let owner = nsritRoll;
  let reportOwner = nsritRoll;
  let reportRequests = 0;
  let loginAttempts = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    assert.ok(path.startsWith('/nsrit/'));
    if (path.endsWith('/Default.aspx') && options.method !== 'POST') {
      return new Response('<form id=form1><input id=txtId2><input id=txtPwd2><input id=imgBtn2></form>', { headers: { 'Set-Cookie': 'init=fixture' } });
    }
    if (path.endsWith('/Default.aspx')) {
      loginAttempts++;
      assert.equal(options.body.get('txtId2'), nsritRoll);
      assert.equal(options.headers.Cookie, 'init=fixture');
      if (options.body.get('txtPwd2') !== 'fixture-password') return new Response('<input id=txtPwd2>');
      return new Response(null, { status: 302, headers: { Location: '/nsrit/StudentMaster.aspx', 'Set-Cookie': 'account=test' } });
    }
    assert.match(options.headers.Cookie, /account=test/);
    if (path.endsWith('/StudentMaster.aspx')) return new Response('<iframe name=capIframe></iframe>');
    if (path.endsWith('/StudentProfile.aspx')) {
      return new Response('<input id="student_txtRollNo" value="' + owner + '"><script src="/nsrit/ajax/StudentProfile,App_Web_studentprofile.aspx.fixture.ashx"></script>');
    }
    reportRequests++;
    assert.equal(options.body, 'RollNo=' + nsritRoll + '\nisImageDisplay=false');
    return new Response('<table><tr><td>' + reportOwner + '</td></tr></table>' + reportHtml);
  });
  assert.equal((await post({ rollNo: nsritRoll })).status, 401);
  assert.equal((await post({ rollNo: '00NU000' })).status, 400);
  assert.equal(fetchMock.mock.callCount(), 0);
  const result = await post({ rollNo: nsritRoll.toLowerCase(), password: 'fixture-password' });
  assert.equal(result.status, 200);
  assert.equal(result.data.college, 'NSRIT');
  assert.equal(result.data.overall.percentage, 95);
  assert.equal(result.data.subjects.length, 2);
  assert.equal((await post({ rollNo: nsritRoll, password: 'invalid-fixture' })).status, 401);
  assert.equal(loginAttempts, 2);
  owner = 'DIFFERENT';
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password' })).status, 502);
  assert.equal(reportRequests, 1);
  owner = nsritRoll;
  reportOwner = 'DIFFERENT';
  assert.equal((await post({ rollNo: nsritRoll, password: 'fixture-password' })).status, 502);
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
