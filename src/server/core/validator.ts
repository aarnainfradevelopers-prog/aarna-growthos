import { HttpError } from './errors.js';
import { normalizePhone } from './phone.js';
import { isValidDate, toSqlDateTime } from './dates.js';

/**
 * Declarative validation. Returns only declared keys, trimmed and typed.
 * Rules: required, string:max, text:max, name, email, phone, int, bool, date, time, datetime, in:a,b, url, slug, array, json (object or list)
 */
export function check(input: Record<string, unknown>, rules: Record<string, string>): Record<string, any> {
  const out: Record<string, any> = {};
  const errors: Record<string, string> = {};
  for (const [field, ruleString] of Object.entries(rules)) {
    const list = ruleString.split('|');
    const required = list.includes('required');
    let raw = input[field];
    if (typeof raw === 'string') raw = raw.replace(/\0/g, '').trim();
    const empty = raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0);
    if (empty) {
      if (required) errors[field] = 'This Field Is Required.';
      else if (field in input) out[field] = null;
      continue;
    }
    const [v, err] = apply(raw, list);
    if (err) errors[field] = err;
    else out[field] = v;
  }
  if (Object.keys(errors).length) throw HttpError.validation(errors);
  return out;
}

function apply(v: unknown, rules: string[]): [unknown, string | null] {
  for (const rule of rules) {
    const i = rule.indexOf(':');
    const name = i < 0 ? rule : rule.slice(0, i);
    const arg = i < 0 ? null : rule.slice(i + 1);
    switch (name) {
      case 'required':
      case 'nullable':
        break;
      case 'string':
      case 'text': {
        if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return [null, 'Enter Text.'];
        let s = String(v);
        if (name === 'string') s = s.replace(/\s+/gu, ' ');
        const max = Number(arg ?? (name === 'string' ? 255 : 5000));
        if ([...s].length > max) return [null, `Keep This Under ${max} Characters.`];
        if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s)) return [null, 'Remove Unsupported Characters.'];
        v = s;
        break;
      }
      case 'name': {
        const s = String(v).replace(/\s+/gu, ' ');
        if ([...s].length < 2 || [...s].length > 120 || !/^[\p{L}\p{M} .'-]+$/u.test(s)) return [null, 'Enter Your Full Name Using Letters Only.'];
        v = s;
        break;
      }
      case 'email': {
        const s = String(v).toLowerCase();
        if (s.length > 190 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return [null, 'Enter A Valid Email Address, Like name@aarnainfradevelopers.in.'];
        v = s;
        break;
      }
      case 'phone': {
        const n = normalizePhone(String(v));
        if (!n) return [null, 'Enter A Valid Mobile Number, Like 98765 43210.'];
        v = n;
        break;
      }
      case 'int': {
        const n = typeof v === 'number' ? v : Number(String(v));
        if (!Number.isInteger(n)) return [null, 'Enter A Whole Number.'];
        v = n;
        break;
      }
      case 'bool': {
        if (typeof v === 'boolean') break;
        const s = String(v).toLowerCase();
        if (['1', 'true', 'yes', 'on'].includes(s)) v = true;
        else if (['0', 'false', 'no', 'off'].includes(s)) v = false;
        else return [null, 'Choose Yes Or No.'];
        break;
      }
      case 'date':
        if (!isValidDate(String(v))) return [null, 'Choose A Valid Date.'];
        v = String(v);
        break;
      case 'time': {
        const s = String(v);
        if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s)) return [null, 'Choose A Valid Time.'];
        v = s.length === 5 ? `${s}:00` : s;
        break;
      }
      case 'datetime': {
        const s = toSqlDateTime(String(v));
        if (!s) return [null, 'Choose A Valid Date And Time.'];
        v = s;
        break;
      }
      case 'in':
        if (!(arg ?? '').split(',').includes(String(v))) return [null, 'Choose One Of The Listed Options.'];
        v = String(v);
        break;
      case 'url': {
        const s = String(v);
        if (s.startsWith('/') && !s.startsWith('//')) break;
        try {
          const u = new URL(s);
          if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
        } catch {
          return [null, 'Enter A Full Https:// Address Or A Site Path Starting With /.'];
        }
        if (s.length > 1024) return [null, 'This Address Is Too Long.'];
        break;
      }
      case 'slug': {
        const s = String(v).toLowerCase();
        if (s.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return [null, 'Use Lowercase Letters, Numbers And Hyphens Only.'];
        v = s;
        break;
      }
      case 'array':
        if (!Array.isArray(v)) return [null, 'Invalid List.'];
        break;
      case 'json':
        if (typeof v !== 'object' || v === null) return [null, 'Invalid Value.'];
        break;
      case 'money': {
        // Rupees: digits with up to 2 decimals (commas and a ₹ sign are tolerated); money:pos requires > 0.
        const s = String(v).replace(/[₹,\s]/g, '');
        if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return [null, 'Enter An Amount In Rupees, Like 250000 Or 2500.50.'];
        const n = Number(s);
        if (arg === 'pos' && n <= 0) return [null, 'Enter An Amount Above Zero.'];
        v = s;
        break;
      }
      default:
        throw new Error(`Unknown Validation Rule: ${name}`);
    }
  }
  return [v, null];
}
