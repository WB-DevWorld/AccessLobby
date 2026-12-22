import { LocalTime } from '@/components/local-time';
import { DataRow } from '@/components/ui';
import type { OrganizationFacts as Facts } from '@/lib/organization-facts';
import { organizationTypeLabel, typeStatusLabels } from '@/lib/organization-profile';

/** Rows for a `dl`. Says "Verified" only for a verified type. */
export function OrganizationFacts({ id, facts }: { id: string; facts: Facts | null }) {
  return <>
    {facts?.organizationType && <DataRow label="Type">{organizationTypeLabel(facts.organizationType)} ({typeStatusLabels[facts.typeStatus].toLowerCase()})</DataRow>}
    {facts?.businessCategory && <DataRow label="Business category">{facts.businessCategory}</DataRow>}
    {facts && <DataRow label="On AccessLobby since"><LocalTime value={facts.createdAt} dateOnly /></DataRow>}
    <DataRow label="Organization ID" mono>{id}</DataRow>
  </>;
}
