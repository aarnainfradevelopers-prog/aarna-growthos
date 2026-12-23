import { PageLoader } from '@/components/ui/Loader';

/** Shown inside the sidebar and header while the next module's code and data start loading. */
export default function Loading() {
  return <PageLoader label="Loading…" />;
}
