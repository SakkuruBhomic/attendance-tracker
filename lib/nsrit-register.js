import { load } from 'cheerio';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NSRIT_PERIODS_PER_DAY = 7;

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

function normSubj(s) {
  return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim();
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

export function readTimeTable(raw) {
  if (!raw) return null;
  const html = String(raw)
    .trim()
    .replace(/^'|'$/g, '')
    .replace(/\\(['"])/g, '$1')
    .replace(/\\r\\n|\\n/g, '\n')
    .replace(/<br\s*\/?>/gi, ' ');
  const $ = load(html);
  const headerRow = $('tr').toArray().find(tr => {
    if ($(tr).find('table').length) return false;
    const cells = $(tr).children('th,td').toArray().map(td => $(td).text().replace(/\s+/g, ' ').trim());
    return /^day\s+of\s+week$/i.test(cells[0] || '') && cells.some(c => /^period\s*1(?:\b|\d{2}:)/i.test(c));
  });
  if (!headerRow) return null;

  const periodCols = [];
  $(headerRow).children('th,td').each((colIdx, td) => {
    const m = $(td).text().replace(/\s+/g, ' ').trim().match(/^period\s*([1-9])(?:\b|\d{2}:)/i);
    if (m) {
      const pIdx = Number(m[1]) - 1;
      if (pIdx >= 0 && pIdx < NSRIT_PERIODS_PER_DAY) periodCols.push([colIdx, pIdx]);
    }
  });
  if (!periodCols.length) return null;

  const schedule = new Map();
  for (const tr of $(headerRow).nextAll('tr').toArray()) {
    const cells = $(tr).children('th,td').toArray();
    const dayText = $(cells[0]).text().replace(/\s+/g, ' ').trim().slice(0, 3).toLowerCase();
    const dayName = WEEKDAYS.find(d => d.toLowerCase() === dayText);
    if (!dayName) continue;
    const slots = Array(NSRIT_PERIODS_PER_DAY).fill('');
    for (const [colIdx, pIdx] of periodCols) {
      slots[pIdx] = $(cells[colIdx]).text().replace(/\s+/g, ' ').trim();
    }
    schedule.set(dayName, slots);
  }
  return schedule.size ? schedule : null;
}

function mapEntriesToPeriods(entries, dayName, timetable) {
  const periods = Array(NSRIT_PERIODS_PER_DAY).fill('-');
  const periodSubjects = Array(NSRIT_PERIODS_PER_DAY).fill('');
  const queues = [];
  for (const entry of entries) {
    queues.push({
      key: normSubj(entry.subject),
      subject: entry.subject,
      marks: [...entry.marks],
    });
  }

  const findQueue = cellText => {
    const full = normSubj(cellText);
    if (!full) return null;
    const exact = queues.find(q => q.marks.length && q.key === full);
    if (exact) return exact;
    const parts = cellText.split(/[\\/]+/).map(normSubj).filter(Boolean);
    for (const part of parts) {
      const hit = queues.find(q => q.marks.length && q.key === part);
      if (hit) return hit;
    }
    return null;
  };

  const daySlots = timetable?.get(dayName);
  if (daySlots) {
    for (let i = 0; i < NSRIT_PERIODS_PER_DAY; i++) {
      const q = findQueue(daySlots[i]);
      if (q) {
        periods[i] = q.marks.shift();
        periodSubjects[i] = q.subject;
      }
    }
  }

  let cursor = 0;
  for (const q of queues) {
    while (q.marks.length) {
      while (cursor < NSRIT_PERIODS_PER_DAY && periods[cursor] !== '-') cursor++;
      if (cursor >= NSRIT_PERIODS_PER_DAY) break;
      periods[cursor] = q.marks.shift();
      periodSubjects[cursor] = q.subject;
      cursor++;
    }
  }

  return { periods, periodSubjects };
}

// Parses NSRIT's Academic Register (and optional TimeTable) into VIIT-compatible daywise 7-period records.
export function readRegister(html, owner, calendar = null, timetable = null) {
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
  const rawDays = [];
  for (const col of cols) {
    const date = $(col).text().trim();
    if (!/^\d{2}\/\d{2}$/.test(date)) break;
    const { fullDate, day } = resolveDayMeta(date, calendar, today);
    rawDays.push({ date, fullDate, day, entries: [], presentCount: 0, absentCount: 0 });
  }
  for (const tr of $(header).nextAll('tr').toArray()) {
    const cells = $(tr).children('td');
    if (!/^\d+$/.test(cells.eq(0).text().trim())) continue;
    const subject = cells.eq(1).text().trim();
    for (const [idx, day] of rawDays.entries()) {
      const text = cells.eq(idx + 2).text().trim();
      if (!text || text === '-') continue;
      const marks = text.toUpperCase().split(/\s+/);
      if (!marks.every(mark => mark === 'P' || mark === 'A')) return null;
      day.entries.push({ subject, marks });
      day.presentCount += marks.filter(mark => mark === 'P').length;
      day.absentCount += marks.filter(mark => mark === 'A').length;
    }
  }
  if (!rawDays.some(d => d.presentCount + d.absentCount > 0)) return null;

  const recentDays = rawDays.map((d, idx) => {
    const { periods, periodSubjects } = mapEntriesToPeriods(d.entries, d.day, timetable);
    return {
      slNo: idx + 1,
      date: d.fullDate,
      shortDate: d.date,
      day: d.day,
      periods,
      periodSubjects,
      presentCount: d.presentCount,
      absentCount: d.absentCount,
      unmarkedCount: periods.filter(p => p === '-').length,
    };
  }).reverse();

  const todayRecord = recentDays.find(d => d.date === today.dmy) || null;
  const latestDay = recentDays.find(d => d.presentCount + d.absentCount > 0) || recentDays[0] || null;
  return {
    periodsPerDay: NSRIT_PERIODS_PER_DAY,
    ...(calendar?.semesterStart && { semesterStart: calendar.semesterStart }),
    ...(calendar?.semesterEnd && { semesterEnd: calendar.semesterEnd }),
    reportDate: today.dmy,
    todayDate: today.dmy,
    hasTodayRecord: Boolean(todayRecord),
    today: todayRecord,
    latestDay,
    recentDays,
  };
}
