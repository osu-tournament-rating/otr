# Match refetch protection

Stable matches and lazer rooms use the same reconciliation transaction. Both a single match request and a tournament refetch reach this path. Migration 0050 creates private lookup tables. It does not queue jobs, reset verification, reverse game modes, or change historical scores.

## Admin actions

- Open **Edit match**, **Edit game**, or **Edit score**. **Protected fields** shows the current value and the latest observed osu! value. An edit link opens the original audit. A source link without an edit indicates a difference of unknown origin.
- A field without a source stays protected. Refetch the match to obtain a comparison. Select a field and save to adopt the displayed source and allow subsequent updates. This also works when the two values agree. If another edit or refetch changes the comparison, reopen the editor.
- **Excluded plays** in the match editor lists removed games and scores. Selecting a play and saving releases its exclusion. Refetch to import it if osu! still returns it. Scores removed individually remain excluded when their game is restored. New deletions appear immediately, even before an older match's first comparison. A merged game contributes scores to its surviving game.
- The normal verification and score override controls still apply. Refetch leaves existing placements intact. The processor still calculates placements during a rating run.

## Stored decisions

The worker fetches outside the transaction. It then locks the match, games, and scores in order and rereads verification and ownership. A conflicting source aborts the write. An incomplete stable event history fails the fetch.

The Phase 1 modification tables keep the admin's audit ID. Each source table points to an observation in the same entity's audit history. Its field delta contains `newSource`, including lazer settings when applicable. Missing observations differ from observed nulls. Identical observations create no further source audit. New 1v1 games retain their native mode and teams. An old conversion's audit keeps its source until historical restoration. Reimporting an explicitly released score for a still-converted game restores only the side recorded on deletion. A clear records the actor and retires both links.

For matches that predate this change, the first successful comparison holds differences in editable fields and stages unfamiliar games and scores in `legacy_refetches.pending`. Existing score overrides and verification decisions keep their normal behavior. A first comparison cannot prove why a value differed. The worker records no inferred admin identity. This process depends on the data the endpoint returns and does not reconstruct missing historical merges. When a score audit records a move with no tracked origin, the worker leaves that score untouched. An occupied player slot prevents restoration of a competing score.

## Local validation

Use the linked worktree stack. Start it with `apps/scripts/otr up --no-web` and run `apps/scripts/otr test`. The database tests use synthetic API responses. The migration needs the Phase 1 audit triggers. Check the resulting source and modification links before any bulk historical refresh. Keep the worker on the compatible release while refetches are enabled.
