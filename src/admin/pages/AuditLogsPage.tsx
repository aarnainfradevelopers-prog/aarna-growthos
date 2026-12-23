import { useState } from 'react';
import { useAdminQuery, type Paged } from '../useAdmin';
import { qs } from '../api';
import { DataTable, FilterSelect, NoResults, PageHeader, Pagination, RangePicker, SearchBox, rangeParams, type Column, type RangeValue } from '../ui/kit';
import { formatDateTime, humanize } from '@/lib/format';

interface Log { id: number; user: string | null; action: string; module: string; recordId: string | null; summary: string | null; changes: Record<string, [unknown, unknown]> | null; ip: string | null; createdAt: string }

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function AuditLogsPage() {
  const [f, setF] = useState({ q: '', module: '', page: 1 });
  const [range, setRange] = useState<RangeValue>({ range: '30d' });
  const { data, error, loading, reload } = useAdminQuery<Paged<Log> & { modules: string[] }>(`/audit-logs${qs({ ...f, ...rangeParams(range), perPage: 50 })}`);
  const columns: Column<Log>[] = [
    { key: 'when', header: 'Date / Time', render: (l) => <span className="whitespace-nowrap">{formatDateTime(l.createdAt)}</span> },
    { key: 'user', header: 'User', render: (l) => l.user ?? 'System' },
    { key: 'action', header: 'Action', render: (l) => humanize(l.action) },
    { key: 'module', header: 'Module', render: (l) => humanize(l.module) },
    { key: 'record', header: 'Record', render: (l) => l.recordId ?? '—' },
    { key: 'summary', header: 'Details', render: (l) => (
      <div>
        <p>{l.summary}</p>
        {l.changes && Object.keys(l.changes).length > 0 && (
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer text-brand-700">{Object.keys(l.changes).length} Field(s) Changed</summary>
            <ul className="mt-1 space-y-0.5 text-ink-muted">{Object.entries(l.changes).map(([k, [a, b]]) => <li key={k} className="break-all"><span className="font-medium text-ink">{k}</span>: {show(a)} → {show(b)}</li>)}</ul>
          </details>
        )}
      </div>
    ) },
    { key: 'ip', header: 'IP', render: (l) => <span className="text-xs text-ink-soft">{l.ip}</span> },
  ];
  return (
    <>
      <PageHeader title="Audit Logs" description="Every Change Made In The Dashboard, Who Made It And When." />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={f.q} onChange={(q) => setF((s) => ({ ...s, q, page: 1 }))} placeholder="User, Details Or Record ID" label="Search Audit Log" />
        <FilterSelect label="Module" value={f.module} onChange={(module) => setF((s) => ({ ...s, module, page: 1 }))} options={(data?.modules ?? []).map((m) => ({ value: m, label: humanize(m) }))} allLabel="All Modules" />
        <RangePicker value={range} onChange={(r) => { setRange(r); setF((s) => ({ ...s, page: 1 })); }} allowAll />
      </div>
      <DataTable caption="Audit Logs" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(l) => l.id} empty={<NoResults filtered={Boolean(f.q || f.module)} what="Log Entries" />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(page) => setF((s) => ({ ...s, page }))} />}
    </>
  );
}
