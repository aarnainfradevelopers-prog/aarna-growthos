import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { humanize } from '@/lib/format';
import { cn } from '@/lib/cn';

/**
 * Charts for the CRM — plain SVG, no chart library. Rules (from the data-viz checklist):
 *  · series colours come from one validated set, assigned in fixed order (SERIES), never cycled;
 *  · 2px lines, ~10% area wash, bars ≤ 24px with 4px rounded data-ends, 2px gaps between touching marks;
 *  · solid hairline grid, clean compact ticks, a single y-axis;
 *  · text always in ink colours, never the series colour; ≥ 2 series always get a legend;
 *  · every chart has a hover tooltip and a screen-reader table with the same numbers.
 */
export interface Point { label: string; value: number }
export interface Series { name: string; color: string }

/** Validated categorical order (light surface): brand maroon, gold, aqua, rose, olive. Slots 4–5 always carry labels. */
export const SERIES = ['#962626', '#E0A82E', '#1BAF7A', '#E87BA4', '#8A8F2A'] as const;
/** Ordinal maroon ramp for ordered stages (funnels); the lightest step still clears 2:1 on the glass. */
export const ORDINAL = ['#C77A7A', '#B35757', '#962626', '#800000', '#6A0606', '#520909'] as const;

const GRID = 'rgba(168,153,140,0.3)';
const AXIS_TEXT = '#7D7067';

export function shortLabel(label: string): string {
  // "2026-10-06" → "6 Oct", "2026-10" → "Oct 26"
  const d = label.length === 7 ? new Date(`${label}-01T00:00:00`) : new Date(`${label}T00:00:00`);
  if (!/^\d{4}-\d{2}/.test(label) || Number.isNaN(d.getTime())) return label;
  return label.length === 7
    ? d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/** 0 / 1K / 2.5L style ticks; Indian lakh/crore for money is done by the caller's `format`. */
export function compactNumber(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e7) return `${+(v / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${+(v / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

/** Rounds the top of the axis to a clean number and returns evenly spaced ticks. */
function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/** Renders at the container's real pixel width so text never scales down on phones. */
function useWidth<T extends HTMLElement = HTMLDivElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(220, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function Legend({ series, values }: { series: Series[]; values?: ReactNode[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[0.75rem] text-ink-muted">
      {series.map((s, i) => (
        <li key={s.name} className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden />
          {s.name}
          {values?.[i] !== undefined && <span className="font-semibold text-ink tabular-nums">{values[i]}</span>}
        </li>
      ))}
    </ul>
  );
}

function Tooltip({ x, width, title, rows }: { x: number; width: number; title: string; rows: { name: string; color: string; value: string }[] }) {
  const left = Math.min(Math.max(x - 80, 0), Math.max(0, width - 160));
  return (
    <div className="glass-strong pointer-events-none absolute top-1 z-10 w-40 rounded-xl px-3 py-2 text-[0.75rem]" style={{ left }} role="presentation">
      <p className="font-medium text-ink-muted">{title}</p>
      {rows.map((r) => (
        <p key={r.name} className="mt-0.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-ink-muted"><span className="h-2 w-2 rounded-full" style={{ background: r.color }} aria-hidden />{r.name}</span>
          <span className="font-semibold text-ink tabular-nums">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

function SrTable({ label, head, rows }: { label: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>{label}</caption>
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
      </table>
    </div>
  );
}

/**
 * Area / line chart for change over time. One or more series share one y-axis (same unit only).
 * Hover shows a crosshair and every series' value at that point.
 */
export function AreaChart({ labels, series, label, height = 220, format = compactNumber, area = true }: {
  labels: string[]; series: (Series & { values: number[] })[]; label: string; height?: number; format?: (v: number) => string; area?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const H = height;
  const pad = { t: 10, r: 10, b: 26, l: 48 };
  const ticks = niceTicks(Math.max(0, ...series.flatMap((s) => s.values)));
  const top = ticks[ticks.length - 1] || 1;
  const n = labels.length;
  const step = n > 1 ? (W - pad.l - pad.r) / (n - 1) : 0;
  const x = (i: number) => pad.l + i * step;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - pad.l) / 70))));
  const pathOf = (vals: number[]) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');

  return (
    <figure className="space-y-2">
      {series.length > 1 && <Legend series={series} />}
      <div ref={ref} className="relative" onMouseLeave={() => setHover(null)}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" role="img" aria-label={label}>
          <defs>
            {series.map((s, k) => (
              <linearGradient key={k} id={`${id}-g${k}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={s.color} stopOpacity={series.length > 1 ? 0.1 : 0.16} />
                <stop offset="1" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill={AXIS_TEXT}>{format(t)}</text>
            </g>
          ))}
          {labels.map((l, i) => (i % every === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= every) ? (
            <text key={l} x={x(i)} y={H - 7} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} fontSize="11" fill={AXIS_TEXT}>{shortLabel(l)}</text>
          ) : null)}
          {area && series.map((s, k) => n > 1 && <path key={`a${k}`} d={`${pathOf(s.values)} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#${id}-g${k})`} />)}
          {series.map((s, k) => n > 1 && <path key={`l${k}`} d={pathOf(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="#3D0A0A" strokeOpacity="0.2" />
              {series.map((s, k) => <circle key={k} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r="4.5" fill={s.color} stroke="#fff" strokeWidth="2" />)}
            </g>
          )}
          {labels.map((l, i) => (
            <rect key={l} x={x(i) - Math.max(step, 8) / 2} y={0} width={Math.max(step, 8)} height={H} fill="transparent" onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />
          ))}
        </svg>
        {hover !== null && labels[hover] && (
          <Tooltip x={x(hover)} width={W} title={shortLabel(labels[hover])} rows={series.map((s) => ({ name: s.name, color: s.color, value: format(s.values[hover] ?? 0) }))} />
        )}
      </div>
      <SrTable label={label} head={['Period', ...series.map((s) => s.name)]} rows={labels.map((l, i) => [l, ...series.map((s) => format(s.values[i] ?? 0))])} />
    </figure>
  );
}

/** Horizontal bar list — readable at any width and accessible as a plain list. */
export function BarList({ data, emptyText = 'No data in this period.', format = humanize, valueFormat = String, color = SERIES[0] }: {
  data: Point[]; emptyText?: string; format?: (s: string) => string; valueFormat?: (v: number) => string; color?: string;
}) {
  const max = Math.max(1, ...data.map((d) => Number(d.value)));
  if (!data.length) return <p className="py-6 text-center text-sm text-ink-muted">{emptyText}</p>;
  return (
    <ul className="space-y-3">
      {data.map((d) => (
        <li key={d.label} title={`${format(d.label)}: ${valueFormat(Number(d.value))}`}>
          <div className="flex items-center justify-between gap-3 text-[0.8rem]">
            <span className="truncate text-ink-muted">{format(d.label)}</span>
            <span className="font-semibold text-ink tabular-nums">{valueFormat(Number(d.value))}</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-stone-200/60" aria-hidden>
            <div className="h-full rounded-full" style={{ width: `${Math.max(2, (Number(d.value) / max) * 100)}%`, background: color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Grouped columns for side-by-side comparisons (e.g. received vs expenses per month). Columns are ≤ 24px with a
 * 4px rounded top, square at the baseline, and a 2px gap between neighbours.
 */
export function GroupedBars({ data, series, label, height = 220, format = compactNumber }: {
  data: { label: string; values: number[] }[]; series: Series[]; label: string; height?: number; format?: (v: number) => string;
}) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const H = height;
  const pad = { t: 10, r: 6, b: 26, l: 52 };
  const ticks = niceTicks(Math.max(0, ...data.flatMap((d) => d.values)));
  const top = ticks[ticks.length - 1] || 1;
  const slot = data.length ? (W - pad.l - pad.r) / data.length : 0;
  const bw = Math.max(3, Math.min(24, (slot * 0.62 - 2 * (series.length - 1)) / Math.max(1, series.length)));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor((W - pad.l) / 56))));
  const col = (x0: number, v: number) => {
    const h = Math.max(0, y(0) - y(v));
    if (h <= 0) return '';
    const r = Math.min(4, h, bw / 2);
    const yt = y(v);
    return `M${x0},${y(0)} V${yt + r} Q${x0},${yt} ${x0 + r},${yt} H${x0 + bw - r} Q${x0 + bw},${yt} ${x0 + bw},${yt + r} V${y(0)} Z`;
  };
  return (
    <figure className="space-y-2">
      <Legend series={series} />
      <div ref={ref} className="relative" onMouseLeave={() => setHover(null)}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" role="img" aria-label={label}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={GRID} />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill={AXIS_TEXT}>{format(t)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x0 = pad.l + i * slot + (slot - (bw * series.length + 2 * (series.length - 1))) / 2;
            return (
              <g key={d.label} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)}>
                <rect x={pad.l + i * slot} y={pad.t} width={slot} height={H - pad.t - pad.b} rx="8" fill={hover === i ? 'rgba(128,0,0,0.05)' : 'transparent'} />
                {d.values.map((v, k) => <path key={k} d={col(x0 + k * (bw + 2), v)} fill={series[k]?.color} />)}
                {i % every === 0 && <text x={pad.l + i * slot + slot / 2} y={H - 7} textAnchor="middle" fontSize="11" fill={AXIS_TEXT}>{shortLabel(d.label)}</text>}
              </g>
            );
          })}
        </svg>
        {hover !== null && data[hover] && (
          <Tooltip x={pad.l + hover * slot + slot / 2} width={W} title={shortLabel(data[hover].label)} rows={series.map((s, k) => ({ name: s.name, color: s.color, value: format(data[hover].values[k] ?? 0) }))} />
        )}
      </div>
      <SrTable label={label} head={['Period', ...series.map((s) => s.name)]} rows={data.map((d) => [d.label, ...d.values.map((v) => format(v))])} />
    </figure>
  );
}

/**
 * Donut for parts of a whole (≤ 5 parts; smaller ones should be folded into "Other" by the caller).
 * Segments are separated by a 2px gap; the legend carries every value and share, so colour is never needed alone.
 */
export function Donut({ data, label, centerLabel, format = (v: number) => v.toLocaleString('en-IN'), size = 148 }: {
  data: { label: string; value: number; color?: string }[]; label: string; centerLabel?: string; format?: (v: number) => string; size?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, boxW] = useWidth<HTMLElement>(400);
  const stacked = boxW < 400;
  const total = data.reduce((s, d) => s + d.value, 0);
  const R = size / 2;
  const r = R - 16;
  const C = 2 * Math.PI * r;
  const gap = data.filter((d) => d.value > 0).length > 1 ? 2 : 0;
  let acc = 0;
  const colors = data.map((d, i) => d.color ?? SERIES[i % SERIES.length]);
  return (
    <figure ref={box} className={cn('flex gap-5', stacked ? 'flex-col items-center' : 'flex-row items-center')}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="-rotate-90">
          <circle cx={R} cy={R} r={r} fill="none" stroke="rgba(168,153,140,0.2)" strokeWidth="14" />
          {total > 0 && data.map((d, i) => {
            const len = (d.value / total) * C;
            const seg = (
              <circle key={d.label} cx={R} cy={R} r={r} fill="none" stroke={colors[i]} strokeWidth={hover === i ? 16 : 14}
                strokeDasharray={`${Math.max(0, len - gap)} ${C}`} strokeDashoffset={-acc} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
            );
            acc += len;
            return d.value > 0 ? seg : null;
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="font-display text-xl font-semibold leading-none tabular-nums">{hover !== null ? format(data[hover].value) : format(total)}</p>
            <p className="mt-1 max-w-[6.5rem] truncate text-[0.68rem] text-ink-soft">{hover !== null ? humanize(data[hover].label) : centerLabel ?? 'Total'}</p>
          </div>
        </div>
      </div>
      <ul className="w-full min-w-0 space-y-1.5 text-[0.8rem]">
        {data.map((d, i) => (
          <li key={d.label} className={cn('flex items-center justify-between gap-3 rounded-lg px-2 py-1', hover === i && 'bg-white/70')} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <span className="inline-flex min-w-0 items-center gap-2 text-ink-muted"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colors[i] }} aria-hidden /><span className="truncate">{humanize(d.label)}</span></span>
            <span className="shrink-0 tabular-nums"><span className="font-semibold text-ink">{format(d.value)}</span><span className="ml-1.5 text-ink-soft">{total ? Math.round((d.value / total) * 100) : 0}%</span></span>
          </li>
        ))}
      </ul>
      <SrTable label={label} head={['Part', 'Value']} rows={data.map((d) => [humanize(d.label), format(d.value)])} />
    </figure>
  );
}

/** Ordered stages (lead → site visit → booking). Each bar shows its count and the share kept from the first stage. */
export function Funnel({ stages, label }: { stages: { label: string; value: number }[]; label: string }) {
  const first = Math.max(1, stages[0]?.value ?? 1);
  return (
    <figure>
      <ol className="space-y-2.5">
        {stages.map((s, i) => (
          <li key={s.label} title={`${s.label}: ${s.value}`}>
            <div className="flex items-baseline justify-between gap-3 text-[0.8rem]">
              <span className="text-ink-muted">{s.label}</span>
              <span className="tabular-nums"><span className="font-semibold text-ink">{s.value.toLocaleString('en-IN')}</span>{i > 0 && <span className="ml-1.5 text-ink-soft">{Math.round((s.value / first) * 100)}%</span>}</span>
            </div>
            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-stone-200/60" aria-hidden>
              <div className="h-full rounded-full" style={{ width: `${Math.max(1.5, (s.value / first) * 100)}%`, background: ORDINAL[Math.min(i, ORDINAL.length - 1)] }} />
            </div>
          </li>
        ))}
      </ol>
      <SrTable label={label} head={['Stage', 'Count']} rows={stages.map((s) => [s.label, s.value])} />
    </figure>
  );
}
