import { useMemo } from 'react';
import { ResourcePage } from '../crm/ResourcePage';
import { Main, Money, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { AREA_UNITS, FACING, label, opts, PROJECT_STATUS, PROJECT_TYPES, PROPERTY_TYPES, UNIT_STATUS, type UnitStatus } from '../crm/labels';
import { StatusBadge } from './AvailabilityPage';
import { idOptions, refreshOptions, useOptions } from '../crm/options';
import { ModuleTabs, PageHeader, type Column } from '../ui/kit';
import { Link, useSearchParams } from '@/lib/router';

interface Project {
  id: number; name: string; code: string | null; project_type: string; status: string; location: string | null; city: string | null; rera_number: string | null;
  description: string | null; units: number; available_units: number; sold_units: number;
}
interface Unit {
  id: number; project_id: number; project_name: string; unit_no: string; property_type: string; block: string | null; floor: string | null; facing: string | null;
  bedrooms: number | null; area: number | null; area_unit: string; base_price: number | null; status: UnitStatus; notes: string | null; booking_id: number | null;
  name: string | null; assigned_name: string | null;
}

const PROJECT_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Project Name', required: true },
  { name: 'code', label: 'Short Code', hint: 'Optional, E.g. GM. Shown On Documents.' },
  { name: 'project_type', label: 'Type', type: 'select', options: opts(PROJECT_TYPES), required: true, initial: 'residential' },
  { name: 'status', label: 'Status', type: 'select', options: opts(PROJECT_STATUS), required: true, initial: 'active' },
  { name: 'city', label: 'City' },
  { name: 'location', label: 'Location / Address' },
  { name: 'rera_number', label: 'RERA Number' },
  { name: 'description', label: 'Description', type: 'textarea' },
];

const UNIT_FIELDS: FieldDef[] = [
  { name: 'project_id', label: 'Project', type: 'project', required: true },
  { name: 'unit_no', label: 'Plot / Flat Number', required: true },
  { name: 'name', label: 'Property Name', placeholder: 'Optional, E.g. Corner Villa 12' },
  { name: 'property_type', label: 'Property Type', type: 'select', options: opts(PROPERTY_TYPES), required: true, initial: 'apartment' },
  { name: 'status', label: 'Starting Availability', type: 'select', options: opts(['available', 'on_hold']), required: true, initial: 'available', createOnly: true, hint: 'Later Changes Are Made In Availability.' },
  { name: 'assigned_to', label: 'Sales Executive', type: 'user' },
  { name: 'block', label: 'Block / Tower' },
  { name: 'floor', label: 'Floor' },
  { name: 'facing', label: 'Facing', type: 'select', options: opts(FACING) },
  { name: 'bedrooms', label: 'Bedrooms', type: 'number' },
  { name: 'area', label: 'Area', type: 'money', placeholder: 'E.g. 1450' },
  { name: 'area_unit', label: 'Area Unit', type: 'select', options: opts(AREA_UNITS), required: true, initial: 'sqft' },
  { name: 'base_price', label: 'Price', type: 'money' },
  { name: 'location', label: 'Location', hint: 'Leave Empty To Use The Project Location.' },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];

export default function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as 'projects' | 'units') || 'units';
  return (
    <>
      <PageHeader title="Property Inventory" description="Projects And Every Unit Or Plot In Them, With Live Availability." />
      <ModuleTabs label="Inventory" tabs={[['units', 'Units & Plots'], ['projects', 'Projects']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'projects' ? <Projects /> : <Units />}
    </>
  );
}

function Projects() {
  const columns: Column<Project>[] = useMemo(() => [
    { key: 'name', header: 'Project', render: (p) => <Main title={p.name} sub={[p.code, p.city].filter(Boolean).join(' · ')} /> },
    { key: 'type', header: 'Type', render: (p) => <Muted>{label(p.project_type)}</Muted> },
    { key: 'status', header: 'Status', render: (p) => <Status value={p.status} /> },
    { key: 'units', header: 'Units', render: (p) => <Link to={`/admin/inventory?tab=units&project=${p.id}`} className="tabular-nums text-brand-700 hover:underline">{p.units}</Link> },
    { key: 'available', header: 'Available', render: (p) => <span className="tabular-nums">{p.available_units}</span> },
    { key: 'sold', header: 'Booked / Sold', render: (p) => <span className="tabular-nums">{p.sold_units}</span> },
    { key: 'rera', header: 'RERA', render: (p) => <Muted>{p.rera_number}</Muted> },
  ], []);
  return (
    <ResourcePage<Project>
      embedded
      resource="projects"
      title="Projects"
      singular="project"
      perms={{ create: 'properties.create', edit: 'properties.edit', delete: 'properties.delete', export: 'properties.view' }}
      columns={columns}
      fields={PROJECT_FIELDS}
      searchPlaceholder="Name, Code Or City"
      filters={[
        { key: 'status', label: 'Status', options: opts(PROJECT_STATUS), allLabel: 'All Statuses' },
        { key: 'type', label: 'Type', options: opts(PROJECT_TYPES), allLabel: 'All Types' },
      ]}
      sorts={[['name', 'Name A–Z'], ['newest', 'Newest'], ['city', 'City']]}
      onChanged={refreshOptions}
      emptyText="projects"
    />
  );
}

function Units() {
  const o = useOptions();
  const [params] = useSearchParams();
  const columns: Column<Unit>[] = useMemo(() => [
    { key: 'unit', header: 'Unit', render: (u) => <Main title={u.name ? `${u.unit_no} · ${u.name}` : u.unit_no} sub={u.project_name} /> },
    { key: 'type', header: 'Type', render: (u) => <Main title={label(u.property_type)} sub={[u.bedrooms ? `${u.bedrooms} BHK` : null, u.block && `Block ${u.block}`, u.floor && `Floor ${u.floor}`].filter(Boolean).join(' · ')} /> },
    { key: 'area', header: 'Area', render: (u) => (u.area ? <span className="whitespace-nowrap tabular-nums">{u.area.toLocaleString('en-IN')} {label(u.area_unit)}</span> : <Muted>—</Muted>) },
    { key: 'facing', header: 'Facing', render: (u) => <Muted>{label(u.facing)}</Muted> },
    { key: 'price', header: 'Price', render: (u) => <Money v={u.base_price} /> },
    { key: 'exec', header: 'Sales Executive', render: (u) => <Muted>{u.assigned_name ?? 'Unassigned'}</Muted> },
    { key: 'status', header: 'Availability', render: (u) => <Link to={`/admin/availability?unit=${u.id}`} title="Open In Availability"><StatusBadge status={u.status} /></Link> },
  ], []);
  return (
    <ResourcePage<Unit>
      embedded
      resource="properties"
      title="Units"
      singular="unit"
      perms={{ create: 'properties.create', edit: 'properties.edit', delete: 'properties.delete', export: 'properties.view' }}
      columns={columns}
      fields={UNIT_FIELDS}
      searchPlaceholder="Unit Number, Project Or Block"
      filters={[
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        { key: 'status', label: 'Status', options: opts(UNIT_STATUS), allLabel: 'All Statuses' },
        { key: 'type', label: 'Type', options: opts(PROPERTY_TYPES), allLabel: 'All Types' },
      ]}
      sorts={[['unit', 'Project & Unit'], ['price_asc', 'Price: Low To High'], ['price_desc', 'Price: High To Low'], ['area', 'Largest First'], ['newest', 'Newest']]}
      newValues={() => (params.get('project') ? { project_id: params.get('project')! } : {})}
      canDelete={(u) => !u.booking_id && u.status !== 'reserved'}
      emptyText="units"
    />
  );
}
