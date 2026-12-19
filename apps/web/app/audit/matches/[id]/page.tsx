import type { Metadata } from 'next';
import { z } from 'zod';
import { AuditEntityType } from '@otr/core/osu';
import AuditHistoryPage from '@/components/audit/AuditHistoryPage';
import { getAuditEntityTitle } from '@/components/audit/AuditPageHeader';
import { parseParamsOrNotFound } from '@/lib/orpc/server-helpers';
import { getAuditEntityNameCached } from '@/lib/orpc/queries/audit';

type PageProps = {
  params: Promise<{ id: string }>;
};

const paramsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

// The audit lookup also knows deleted names. Neither title needs the games or scores.
async function getMatchName(id: number): Promise<string | null> {
  const { entityName } = await getAuditEntityNameCached(
    AuditEntityType.Match,
    id
  );
  return entityName;
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return { title: 'Audit history' };

  const name = await getMatchName(parsed.data.id);

  return {
    title: `Audit: ${getAuditEntityTitle(AuditEntityType.Match, parsed.data.id, name)}`,
  };
}

export default async function MatchAuditPage({ params }: PageProps) {
  const { id } = parseParamsOrNotFound(paramsSchema, await params);

  const name = await getMatchName(id);

  return (
    <AuditHistoryPage
      entityType={AuditEntityType.Match}
      entityId={id}
      entityName={name ?? undefined}
    />
  );
}
