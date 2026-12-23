import { humanize } from '@/lib/format';

/** Choice lists — mirror the CHECK constraints in database/aarna_crm.sql and src/server/crud/resources.ts. */
export const PROPERTY_TYPES = ['apartment', 'villa', 'plot', 'independent_house', 'commercial', 'farm_land'] as const;
export const PROJECT_TYPES = ['residential', 'plotted', 'villas', 'commercial', 'mixed', 'farm_land'] as const;
export const PROJECT_STATUS = ['upcoming', 'active', 'completed', 'on_hold'] as const;
export const UNIT_STATUS = ['available', 'reserved', 'booked', 'sold', 'on_hold'] as const;
export type UnitStatus = (typeof UNIT_STATUS)[number];
/** One colour per availability status, used by tiles, legends, pills and charts alike (colour is never the only cue). */
export const UNIT_STYLE: Record<UnitStatus, { label: string; dot: string; tile: string; chart: string }> = {
  available: { label: 'Available', dot: 'bg-emerald-500', tile: 'bg-emerald-50/90 ring-emerald-300/80 text-emerald-900 hover:bg-emerald-100/90', chart: '#1BAF7A' },
  reserved: { label: 'Reserved', dot: 'bg-amber-500', tile: 'bg-amber-50/90 ring-amber-300/80 text-amber-900 hover:bg-amber-100/90', chart: '#E0A82E' },
  booked: { label: 'Booked', dot: 'bg-rose-500', tile: 'bg-rose-50/90 ring-rose-300/80 text-rose-900 hover:bg-rose-100/90', chart: '#E87BA4' },
  sold: { label: 'Sold', dot: 'bg-brand-600', tile: 'bg-brand-600 ring-brand-700 text-white hover:bg-brand-700', chart: '#800000' },
  on_hold: { label: 'On Hold', dot: 'bg-stone-400', tile: 'bg-stone-100/90 ring-stone-300 text-stone-700 hover:bg-stone-200/80', chart: '#A8998C' },
};
export const FACING = ['north', 'south', 'east', 'west', 'north_east', 'north_west', 'south_east', 'south_west'] as const;
export const AREA_UNITS = ['sqft', 'sqyd', 'sqm', 'acre'] as const;
export const PRIORITY = ['low', 'medium', 'high'] as const;
export const VISIT_STATUS = ['scheduled', 'completed', 'cancelled', 'no_show', 'rescheduled'] as const;
export const VISIT_OUTCOME = ['interested', 'thinking', 'not_interested', 'booked'] as const;
export const TASK_TYPES = ['call', 'meeting', 'follow_up', 'email', 'whatsapp', 'site_visit', 'document', 'other'] as const;
export const TASK_STATUS = ['open', 'in_progress', 'done', 'cancelled'] as const;
export const QUOTE_STATUS = ['draft', 'sent', 'accepted', 'rejected', 'expired'] as const;
export const BOOKING_STATUS = ['booked', 'agreement_signed', 'registered', 'cancelled'] as const;
export const PAY_STATUS = ['pending', 'paid', 'cancelled'] as const;
export const METHODS = ['cash', 'upi', 'bank_transfer', 'cheque', 'card', 'home_loan', 'other'] as const;
export const INCOME_CATEGORIES = ['customer_payment', 'other_income'] as const;
export const EXPENSE_CATEGORIES = ['marketing', 'commission', 'salaries', 'office', 'construction', 'legal', 'taxes', 'travel', 'refund', 'other'] as const;
export const CHARGE_TYPES = ['fixed', 'per_area', 'percent'] as const;
export const ACTIVITY_TYPES = ['note', 'call', 'email', 'meeting', 'whatsapp'] as const;

const SPECIAL: Record<string, string> = {
  sqft: 'sq ft', sqyd: 'sq yd', sqm: 'sq m', upi: 'UPI', whatsapp: 'WhatsApp', no_show: 'No-Show', per_area: 'Per Unit Of Area',
  north_east: 'North-East', north_west: 'North-West', south_east: 'South-East', south_west: 'South-West', on_hold: 'On Hold',
};
export const label = (v: string | null | undefined) => (v ? SPECIAL[v] ?? humanize(v) : '');
export const opts = (values: readonly string[]) => values.map((v) => ({ value: v, label: label(v) }));

/** "2026-10-06T14:30" for <input type="datetime-local">, from a server "YYYY-MM-DD HH:MM:SS". */
export const toInputDateTime = (s: string | null | undefined) => (s ? String(s).replace(' ', 'T').slice(0, 16) : '');
export const toInputDate = (s: string | null | undefined) => (s ? String(s).slice(0, 10) : '');
