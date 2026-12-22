# Validate a historical 1v1 rollout

Use this checklist with the [restoration command](native-mode-restoration.md). Run from the repository root with migrations through 0054. A deployment creates an empty publication receipt table. It does not change game modes or enqueue statistics.

## Before the first write

1. Rehearse on a disposable copy. Keep a recoverable database backup and the original source archive. Pause competing writes, including automation, refetches, statistics and rating runs. Check the target database.
1. Generate and review a fresh plan on that database. Set `$plan` to its file path and `$hash` to the printed SHA-256. Choose a new private path for `$before`.
1. Capture the baseline. Save the returned snapshot digest as `$approval`.

```sh
restore=apps/data-worker/src/reconciliation/native-mode.ts
gate=apps/data-worker/src/reconciliation/validate-native.ts
bun "$gate" capture "$before" --plan "$plan" --confirm "$hash"
```

The baseline contains counts and digests. It covers every tournament, match, game and score, plus field corrections, recorded sources, merge history, moved scores, exclusions and pending refetch comparisons. Changes outside the selected tournament also fail validation.

## Canary and completion

```sh
bun "$restore" apply "$plan" --cache "$archive" --cache "$supplement" --confirm "$hash" --batches 1
bun "$gate" canary "$before" --plan "$plan" --confirm "$hash"
```

Check the reported number of games and scores against the first batch. Only the canary check allows pending entries. If there is any drift or a command fails, stop and inspect it. An interrupted run keeps its completed batches.

```sh
bun "$restore" apply "$plan" --cache "$archive" --cache "$supplement" --confirm "$hash"
bun "$gate" verify "$before" --plan "$plan" --confirm "$hash"
```

Finish verification and publication before the next rating run. New score placements change row versions and invalidate the pre-run snapshot. After a rating run, use the statistics and rating comparisons below. Keep the original snapshot for recovery.

The gate validates each changed object's current version, its field audit and the shared batch event. It reconstructs the old values and any retired comparison links from those audits, then compares the full database fingerprints. Publication requires all planned matches to pass.

## Statistics

```sh
bun "$gate" publish "$before" --plan "$plan" --confirm "$hash" --approve "$approval"
```

Publication repeats verification. A single transaction writes a receipt and requests statistics once per verified, rated 1v1 tournament in the plan. This includes lobbies where players switched TeamVs colors or matches were merged. The release check evaluates opponent relationships before scheduling statistics. A verified match with an unresolved roster defers that tournament. Scheduled rating jobs preserve its last complete statistics while the issue is open. Admins can resolve it in the [roster queue](https://otr.stagec.net/admin/rosters). Saving the decision requests its statistics separately. No verification decisions change.

Resume the statistics worker and wait for completion. Check results before the 14-day job retention period expires.

```sh
bun "$gate" results "$before" --plan "$plan" --confirm "$hash"
```

The report requires a successful job for each requested tournament. It checks per-game rosters against the recorded scores, independently counts points, and compares match winners, teammates, opponents and tournament totals. Tied maps award neither side a point. Investigate any failed or missing job before reopening normal processing.

## Rating comparison on disposable copies

Run the same release processor on two copies of the same input, one before restoration and one after. Keep both runs in the same weekly decay interval. Each run rewrites ratings in its own database. Save the control result to a new file, then switch to the restored copy for comparison.

```sh
bun "$gate" ratings "$control"
bun "$gate" compare-ratings "$control"
```

The check compares current ratings, volatility, percentiles, ranks, peak ranks and dates, adjustment history, scores and placements. A different digest fails even if all row counts agree.

## Recovery

Stop the worker and any active batches. Use the same plan and confirmation to [compensate unchanged rows](native-mode-restoration.md#compensate). Check the restored input against the original baseline.

```sh
bun "$gate" reverted "$before" --plan "$plan" --confirm "$hash"
```

A later edit can prevent compensation. Preserve it and inspect the stale match IDs. If statistics had already been published, refresh them for the affected tournaments after recovery. Retain the plan, both audit events, snapshot, checksums and validation output.
