// The NSRIT student attendance table uses Sl.No., Subject, Held, Attend, %.
// Both portal responses and pasted reports use the same validation and math.
export function parseAttendanceRows(rows) {
  const headings = /^(?:sl\.?\s*no\.?\|)?subject\|held\|attend(?:ed)?\|(?:%|percentage)$/i;
  const header = rows.findIndex(cells => headings.test(cells.join('|')));
  if (header < 0) return null;

  const subjects = [];
  let overall;
  const hasSerial = rows[header].length === 5;
  for (const cells of rows.slice(header + 1)) {
    const values = [...cells];
    if (hasSerial && /^\d+$/.test(values[0])) values.shift();
    if (!values.some(Boolean)) continue;
    const [name, held, present, pct] = values;
    const isTotal = /^(?:grand\s+)?total\s*:?$/i.test(name);
    if (!name || values.length !== 4 || !/^\d+$/.test(held) || !/^\d+$/.test(present)) {
      throw new Error('Copy the full attendance table, including the headers and Total row.');
    }
    const total = Number(held);
    const attended = Number(present);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(attended) || attended > total) {
      throw new Error('The report contains invalid class counts.');
    }
    const reported = Number(pct.replace(/\s*%$/, ''));
    const percentage = total === 0 ? 0 : reported;
    if (total > 0 && (!/^\d+(?:\.\d+)?\s*%?$/.test(pct) || percentage > 100)) {
      throw new Error('The report contains an unreadable percentage.');
    }
    if (isTotal) {
      overall = { total, attended, percentage };
      break;
    }
    subjects.push({ name, total, attended, percentage });
  }
  if (!overall || (!subjects.length && overall.total > 0)) {
    throw new Error('Copy the full attendance table through the Total row.');
  }
  return { subjects, overall };
}

export function parsePastedReport(text) {
  const rows = text.trim().split(/\r?\n/).map(line =>
    line.trim().split(/\t+| {2,}/).map(cell => cell.trim()));
  const report = parseAttendanceRows(rows);
  if (!report) throw new Error('Copy the table with the Subject, Held, Attend and % columns.');
  return report;
}
