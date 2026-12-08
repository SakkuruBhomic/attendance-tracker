import { load } from 'cheerio';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parseDMY(str) {
  const m = String(str || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const d = Number(m[1]);
  const mon = Number(m[2]);
  const y = Number(m[3]);
  const dt = new Date(Date.UTC(y, mon - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mon - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}

function getTodayIST() {
  const ist = new Date(Date.now() + 5.5 * 3600_000);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  return { dd, mm, yyyy, dmy: `${dd}/${mm}/${yyyy}` };
}

function resolveDayMeta(ddmm, calendar, today) {
  const [ddStr, mmStr] = ddmm.split('/');
  const d = Number(ddStr);
  const m = Number(mmStr);
  const startDt = parseDMY(calendar?.semesterStart);
  const endDt = parseDMY(calendar?.semesterEnd);
  let year = today.yyyy;
  if (startDt && endDt) {
    const startYear = startDt.getUTCFullYear();
    const endYear = endDt.getUTCFullYear();
    const candidates = startYear === endYear ? [startYear] : [startYear, endYear];
    const pad = 14 * 86_400_000;
    const match = candidates.find(y => {
      const t = Date.UTC(y, m - 1, d);
      return t >= startDt.getTime() - pad && t <= endDt.getTime() + pad;
    });
    if (match) year = match;
  } else if (m > Number(today.mm) + 1) {
    year -= 1;
  }
  const dt = new Date(Date.UTC(year, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return { fullDate: ddmm, day: '' };
  return {
    fullDate: `${ddStr}/${mmStr}/${year}`,
    day: WEEKDAYS[dt.getUTCDay()],
  };
}

export function readAcademicCalendar(html) {
  if (!html) return null;
  const $ = load(html);
  const dates = [];
  $('table tr').each((_, tr) => {
    const cells = $(tr).children('td').toArray().map(td => $(td).text().replace(/\s+/g, ' ').trim());
    const found = cells.filter(text => /^\d{2}\/\d{2}\/\d{4}$/.test(text));
    if (found.length >= 2) dates.push({ semesterStart: found[0], semesterEnd: found[1] });
  });
  return dates.length ? dates[dates.length - 1] : null;
}

// The portal groups marks by subject and DD/MM. It does not give them period numbers.
export function readRegister(html, owner, calendar = null) {
  const $ = load(html);
  const ownReport = $('td.reportData2').toArray().some(td =>
    $(td).text().replace(/^\s*:\s*/, '').trim().toUpperCase() === owner);
  if (!ownReport) return null;
  const header = $('tr').toArray().find(tr => {
    const cells = $(tr).children('th,td');
    return cells.eq(1).text().trim().toLowerCase() === 'subject' && /^\d{2}\/\d{2}$/.test(cells.eq(2).text().trim());
  });
  if (!header) return null;
  const today = getTodayIST();
  const cols = $(header).children('th,td').toArray().slice(2);
  const days = [];
  for (const col of cols) {
    const date = $(col).text().trim();
    if (!/^\d{2}\/\d{2}$/.test(date)) break;
    const { fullDate, day } = resolveDayMeta(date, calendar, today);
    days.push({ date, fullDate, day, entries: [], presentCount: 0, absentCount: 0 });
  }
  for (const tr of $(header).nextAll('tr').toArray()) {
    const cells = $(tr).children('td');
    if (!/^\d+$/.test(cells.eq(0).text().trim())) continue;
    const subject = cells.eq(1).text().trim();
    for (const [idx, day] of days.entries()) {
      const text = cells.eq(idx + 2).text().trim();
      if (!text || text === '-') continue;
      const marks = text.toUpperCase().split(/\s+/);
      if (!marks.every(mark => mark === 'P' || mark === 'A')) return null;
      day.entries.push({ subject, marks });
      day.presentCount += marks.filter(mark => mark === 'P').length;
      day.absentCount += marks.filter(mark => mark === 'A').length;
    }
  }
  const frequencies = new Map();
  for (const day of days) {
    const count = day.presentCount + day.absentCount;
    if (count > 0) frequencies.set(count, (frequencies.get(count) || 0) + 1);
  }
  if (!frequencies.size) return null;
  const [[periodsPerDay]] = [...frequencies].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const recentDays = days.reverse();
  const latestDay = recentDays.find(day => day.entries.length);
  return {
    periodsPerDay,
    ...(calendar?.semesterStart && { semesterStart: calendar.semesterStart }),
    ...(calendar?.semesterEnd && { semesterEnd: calendar.semesterEnd }),
    reportDate: today.dmy,
    todayDate: today.dmy,
    recentDays,
    latestDay,
  };
}
