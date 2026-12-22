# Restore historical 1v1 game modes

The data worker no longer converts new 1v1 games. The offline command below handles historical games. Migration 0052 creates the restoration journal and source tracking triggers. Neither a deploy nor a worker restart runs the command.

## Inputs

Run from the repository root on the release that contains migration 0052. The command uses the root `DATABASE_URL`. Use a disposable stack for development. Confirm the target, keep the input files private and take a recoverable snapshot before a live run. Pause competing fetch, check, statistics and rating work during the write and verification steps.

Each `--cache` directory contains local `cache/<osuMatchId>.json` files and `manifest/*.sha256` checksum lists in the two-space format produced by `sha256sum`. Use the retained comparison archive. A lobby projection contains `matchId` and `games`. Each game has `id`, `beatmap_id`, `team_type` and `scores` with `user_id` and `match.team`. A supplement can corroborate an existing audit. For unaudited games the command also checks the original `baseline.csv.gz` and its checksum from the archive. It makes no osu! API requests.

## Plan

```sh
tool=apps/data-worker/src/reconciliation/native-mode.ts
bun "$tool" plan "$plan" --cache "$archive" --cache "$supplement"
```

Use a new absolute file path for `$plan`. For a canary restricted to one tournament, add `--tournament` and its o!TR ID. Use the same cache directories throughout the run. The read-only plan records source hashes, match and game identities, selected score IDs and colors, conversion audits, excluded games, supporting plays and row fingerprints. Keep the file and the printed SHA-256 together. Regenerate the plan on each target. PostgreSQL row versions differ across imports.

Review the counts and exceptions before writing.

- A mode audit must show a real, unattributed HeadToHead to TeamVs transition as the latest mode change. A score must independently show the corresponding neutral-to-color change. A shared event must also match in time. The command excludes refetch events and untagged transitions after the converter retired. Legacy events without IDs require identical timestamps or one matching update less than 50 ms later during June through August 2025. An unknown creation date needs separate corroboration for that offset.
- A recorded TeamVs creation, an admin reversal, an active admin correction, a contradictory source observation or an unexplained score change prevents restoration. A score link from game ID zero requires independent evidence. A merged play also requires a recorded move and exactly one matching neutral play on the same beatmap.
- Missing mode history requires matching lobby, game, beatmap and retained player IDs with neutral HeadToHead source scores and an unchanged baseline. If both beatmap IDs are absent, three other identified games in the same lobby must corroborate the players and sides. Extra source scores stay excluded. Source evidence alone cannot identify the author of a historical change.
- Only the game mode and identified score colors change. Verified and Rejected decisions, reviewer IDs, score values, placements, merges and native TeamVs games stay intact. A new ambiguous rated match goes to [Roster issues](https://otr.stagec.net/admin/rosters).

## Apply and resume

Set `$hash` to the digest of the reviewed file. Start with one batch.

```sh
bun "$tool" apply "$plan" --cache "$archive" --cache "$supplement" --confirm "$hash" --batches 1
```

Each transaction locks at most 64 matches in parent-first order, repeats the evidence checks and verifies both the new values and trigger-generated audit IDs. The journal records the event, game and score audits, and the post-write fingerprint for each match. A failed transaction rolls back the whole batch. For a confirmed conversion, the new audit keeps the ID of the released neutral source observation. A changed match stays untouched and appears in `stale` with exit code 2. Review drift before proceeding.

After checking the canary, repeat without `--batches 1` to process the remaining matches. An interrupted run resumes from the journal. The command never fetches data, changes verification decisions or schedules jobs. Validate the final data and rebuild affected statistics before reopening normal processing.

## Compensate

```sh
bun "$tool" rollback "$plan" --confirm "$hash"
```

Rollback uses the same file, even after a partial run. It restores original values and released source links only where the post-write fingerprint still matches and appends new audits. A subsequent edit, including a rating run that changed scores, can leave matches in `stale`. Reconcile those separately. Retain both audit events. A repeated command skips compensated entries.
