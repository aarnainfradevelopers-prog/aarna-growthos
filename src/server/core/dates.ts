/** All business dates are Indian Standard Time, independent of the server's own timezone. */
const IST_OFFSET_MS = 330 * 60_000;

const ist = (ms = Date.now()) => new Date(ms + IST_OFFSET_MS);

/** 'YYYY-MM-DD' in IST, optionally offset by whole days. */
export function todayIst(offsetDays = 0): string {
  return ist(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Parses a user-supplied date/time (ISO or 'YYYY-MM-DD HH:MM[:SS]', treated as IST) to SQL format, or null. */
export function toSqlDateTime(input: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input.trim());
  if (m) {
    const s = `${m[1]} ${m[2]}:${m[3]}:${m[4] ?? '00'}`;
    return isValidDate(m[1]) && +m[2] < 24 && +m[3] < 60 ? s : null;
  }
  const t = Date.parse(input);
  return Number.isNaN(t) ? null : ist(t).toISOString().slice(0, 19).replace('T', ' ');
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(sqlOrDate: string) {
  const [d, t = '00:00:00'] = sqlOrDate.split(/[ T]/);
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const wd = new Date(Date.UTC(y, mo - 1, da)).getUTCDay();
  return { y, mo, da, h, mi, wd };
}

/** "Mon 6 Oct" */
export const fmtDayShort = (s: string) => { const p = parts(s); return `${DAYS[p.wd]} ${p.da} ${MONTHS[p.mo - 1]}`; };
/** "10:30 AM" from "10:30:00" or a datetime */
export const fmtTime = (s: string) => {
  const t = s.includes(' ') || s.includes('T') ? s.split(/[ T]/)[1] : s;
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
