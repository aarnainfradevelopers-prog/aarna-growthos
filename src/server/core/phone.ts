/** Normalises to digits with country code (default India). Returns null if implausible. */
export function normalizePhone(raw: string): string | null {
  const hasPlus = raw.trim().startsWith('+');
  let d = raw.replace(/\D+/g, '');
  if (!hasPlus && d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10 && /^[6-9]/.test(d)) return '91' + d;
  if (d.length === 12 && /^91[6-9]/.test(d)) return d;
  if (hasPlus && d.length >= 8 && d.length <= 15 && d[0] !== '0') return d;
  return null;
}

export function displayPhone(digits: string): string {
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
}
