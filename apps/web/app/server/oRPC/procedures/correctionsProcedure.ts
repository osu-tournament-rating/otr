import { readExclusions } from './matches/refetchExclusions';
import { z } from 'zod';
import {
  CorrectableObjectSchema,
  CorrectionKeySchema,
  RefetchExclusionSchema,
} from '@/lib/orpc/schema/match';
import { adminProcedure } from './base';
import { readCorrections } from './shared/corrections';

export const listCorrections = adminProcedure
  .input(
    z.object({ kind: CorrectableObjectSchema, id: z.number().int().positive() })
  )
  .output(
    z.object({
      fields: z.array(CorrectionKeySchema),
      exclusions: z.array(RefetchExclusionSchema),
    })
  )
  .handler(async ({ input, context }) => ({
    fields: await readCorrections(context.db, input.kind, input.id),
    exclusions:
      input.kind === 'matches'
        ? await readExclusions(context.db, input.id)
        : [],
  }));
