export function humanize(s: string | null | undefined): string {
  if (!s) return '';
  // Title Case: every word capitalised ("Agreement Signed", "Home Loan").
  return s.replace(/[_-]+/g, ' ').split(' ').map((w, i) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Parses "YYYY-MM-DD HH:MM:SS" (server IST) safely across browsers. */
export function parseDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDate(s: string | null | undefined): string {
  const d = parseDate(s);
  return d ? dateFmt.format(d) : '—';
}

export function formatDateTime(s: string | null | undefined): string {
  const d = parseDate(s);
  return d ? dateTimeFmt.format(d) : '—';
}

export function timeAgo(s: string | null | undefined): string {
  const d = parseDate(s);
  if (!d) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'Just Now';
  if (mins < 60) return `${mins} Min Ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? 'Hour' : 'Hours'} Ago`;
  const days = Math.round(hrs / 24);
  return days < 30 ? `${days} ${days === 1 ? 'Day' : 'Days'} Ago` : formatDate(s);
}

/** "919959354255" → "+91 99593 54255" */
export function displayPhone(digits: string | null | undefined): string {
  if (!digits) return '';
  const d = digits.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return d ? `+${d}` : '';
}

export function telHref(phone: string | null | undefined): string {
  return `tel:+${(phone ?? '').replace(/\D/g, '').replace(/^(?!91)(\d{10})$/, '91$1')}`;
}

export function whatsappHref(phone: string | null | undefined, text?: string): string {
  const d = (phone ?? '').replace(/\D/g, '');
  const n = d.length === 10 ? `91${d}` : d;
  return `https://wa.me/${n}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

const inrFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
/** Rupees in Indian grouping: 2500000 → "₹25,00,000"; compact → "₹25 L" / "₹1.2 Cr" (for cards and charts). */
export function inr(n: number | null | undefined, compact = false): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const sign = n < 0 ? '−' : '';
  const a = Math.abs(n);
  if (compact && a >= 1e7) return `${sign}₹${trim(a / 1e7)} Cr`;
  if (compact && a >= 1e5) return `${sign}₹${trim(a / 1e5)} L`;
  if (compact && a >= 1e3) return `${sign}₹${trim(a / 1e3)} K`;
  return `${sign}₹${inrFmt.format(a)}`;
}
const trim = (v: number) => (v >= 100 ? Math.round(v).toString() : v.toFixed(v >= 10 ? 1 : 2).replace(/\.?0+$/, ''));

/** "+12%" / "−5%" change against a previous figure; null when there is nothing to compare with. */
export function change(now: number, before: number): string | null {
  if (!before) return null;
  const p = Math.round(((now - before) / Math.abs(before)) * 100);
  return `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p)}%`;
}
