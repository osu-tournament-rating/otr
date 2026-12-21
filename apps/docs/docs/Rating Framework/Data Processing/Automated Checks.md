The [[Platform Architecture#data worker|Data worker]] has numerous responsibilities, one of them being a data processing step known as automated checks. These checks are responsible for identifying, flagging, and in some cases fixing various discrepancies found in our data.

## Processing Order

Automated checks are performed in a bottom-up hierarchical order. Child entities are processed before their parents so that parent entities have full context of how their children fared during the automated checks process.

1. Score checks
1. Game checks
1. Match checks
1. Tournament checks

After these checks, a `PreRejected` tournament marks its undecided matches `PreRejected`. A `PreRejected` match does the same for its games, and a `PreRejected` game for its scores. The worker adds `RejectedTournament`, `RejectedMatch` or `RejectedGame` to the child's own reasons. It recalculates inherited reasons on the next run. Normal checks preserve each admin's `Verified` or `Rejected` decision.

## Score Checks

Each score in each game is evaluated against the following checks in order.

1. **Minimum Score**: If score value ≤ 1,000, apply `ScoreBelowMinimum` rejection. Otherwise, proceed.
1. **Invalid Mods**: If score contains SuddenDeath, Perfect, Relax, Autoplay, or Relax2 mods, or any [[#Invalid lazer mods|invalid lazer mod]], apply `InvalidMods` rejection. Otherwise, proceed.
1. **Ruleset Match**: If score ruleset differs from tournament ruleset, apply `RulesetMismatch` rejection. Otherwise, proceed.
1. **Status Assignment**: If no rejection reasons were applied, set status to `PreVerified`. Otherwise, set to `PreRejected`.

### Invalid lazer mods

Games and scores featuring any of these lazer mods are not allowed:

- Autoplay (AT)
- Cinema (CN)
- Relax (RX)
- Autopilot (AP)
- Sudden Death (SD)
- Perfect (PF)

## Game Checks

Each game in each match is evaluated against the following checks in order.

1. **Beatmap Usage**: If beatmap is null, skip to the next check. If tournament has a known pool and beatmap is not in the pool, apply `BeatmapNotPooled` rejection. If no pool is defined and the beatmap appears exactly once across the tournament, apply `BeatmapUsedOnce` warning.
1. **End Time**: If end time is null, unparseable, or ≤ Unix epoch (1970-01-01), apply `NoEndTime` rejection. Otherwise, proceed.
1. **Invalid Mods**: If game contains SuddenDeath, Perfect, Relax, Autoplay, or Relax2 mods, or any [[#Invalid lazer mods|invalid lazer mod]], apply `InvalidMods` rejection. Otherwise, proceed.
1. **Ruleset Match**: If game ruleset differs from tournament ruleset, apply `RulesetMismatch` rejection. Otherwise, proceed.
1. **Score Counts**: If total score count is 0, apply `NoScores` rejection. If valid score count is 0, apply `NoValidScores` rejection. If valid score count is odd or does not match lobby size requirements, apply `LobbySizeMismatch` rejection. Otherwise, proceed. Valid scores are scores which are PreVerified or Verified.
1. **Scoring Type**: If scoring type is not ScoreV2 or Lazer, apply `InvalidScoringType` rejection. Otherwise, proceed.
1. **Team Type**. All lobby sizes support `TeamVs`. Only a lobby size of one supports `HeadToHead`. Other modes receive `InvalidTeamType`.
1. **Status Assignment**: If no rejection reasons were applied, set status to `PreVerified`. Otherwise, set to `PreRejected`.

## Match Checks

Each match is evaluated against the following checks. Warning checks are applied first, followed by rejection checks.

### Warning Checks

1. **Unexpected Beatmaps**: If games beyond the first 2 (sorted by start time) have `BeatmapNotPooled` rejection, apply `UnexpectedBeatmapsFound` warning.
1. **Name Format**: If match name does not match pattern `(Team) vs. (Team)`, apply `UnexpectedNameFormat` warning.
1. **Roster Integrity**: If players appear on both team rosters across valid games, apply `OverlappingRosters` unless the 1v1 rosters can be determined from opponents or confirmed assignments.

### Rejection Checks

1. **End Time**: If end time is null or ≤ Unix epoch (1970-01-01), apply `NoEndTime` rejection. Otherwise, proceed.
1. **Game Counts**: If total game count is 0, apply `NoGames` rejection. If valid game count is 0, apply `NoValidGames` rejection. If valid game count < 3, apply `UnexpectedGameCount` rejection. If valid game count is 3-4, apply `LowGameCount` warning in addition to passing.
1. **Name Prefix**: If match name does not start with tournament abbreviation (case-insensitive), apply `NamePrefixMismatch` rejection. Otherwise, proceed.

### Head-to-head opponents

A 1v1 match can include both `HeadToHead` and `TeamVs` games. The worker keeps the mode and score teams of each game. For lazer, the worker reads the mode recorded for each playlist item.

1. Score checks run first. A referee who scored zero receives `ScoreBelowMinimum` and does not count as an opponent.
1. A head-to-head game with fewer or more than two eligible players receives `LobbySizeMismatch`. A size mismatch alone does not create a roster issue.
1. Each eligible 1v1 game must have two distinct players. Its two players are opponents. The worker checks all eligible games in the same match for teammates who faced a common opponent.
1. The worker combines those relationships across the tournament. A player stays on one team. No two opponents can become teammates. A documented roster limit applies across all rounds.
1. An admin's confirmed rosters and consistent native team assignments can connect otherwise separate pairs. If colors change, each game's recorded teams stay intact. Scores, slots, seeds, brackets and lobby titles do not determine the roster.
1. The roster editor can show a pair whose scores were pre-rejected only because of the game. A score with its own rejection reason stays excluded.
1. The worker uses a split only when no other assignment fits, apart from swapping the two side labels. If assignments conflict, multiple splits remain possible or the search reaches its limit, an admin can [[Data Verification#Resolving 1v1 rosters|review the evidence]]. Unresolved pending matches receive “Unresolved 1v1 opponents” (`FailedTeamVsConversion`) and are `PreRejected`. Normal checks preserve existing `Verified` and `Rejected` decisions.

For example, Alice and Bob both face Dina in the first match. In a later match, Alice and Charlie each face Eli. Alice links all three teammates, even if Bob sat out the later match. Facing the same opponent in separate matches alone would not establish a team.

### Status Assignment

If no rejection reasons were applied, set status to `PreVerified`. Otherwise, set to `PreRejected`.

## Tournament Checks

The tournament is evaluated against the following checks in order.

1. **Match Existence**: If no matches with games exist, apply `NoVerifiedMatches` rejection. Otherwise, proceed.
1. **Verified Match Count**: If no matches are PreVerified or Verified, apply `NoVerifiedMatches` rejection. Otherwise, proceed.
1. **Verification Threshold**: If the ratio of verified matches to total matches with games is < 80%, apply `NotEnoughVerifiedMatches` rejection. Otherwise, proceed.
1. **Status Assignment**: If no rejection reasons were applied, set status to `PreVerified`. Otherwise, set to `PreRejected`.

## Rejection Reasons Reference

| Entity | Rejection Reason | Trigger Condition |
|--------|------------------|-------------------|
| Score | `ScoreBelowMinimum` | Score value ≤ 1,000 |
| Score | `InvalidMods` | Contains SuddenDeath, Perfect, Relax, Autoplay, or Relax2, or an invalid lazer mod |
| Score | `RulesetMismatch` | Ruleset differs from tournament |
| Game | `BeatmapNotPooled` | Beatmap not in tournament pool (when pool exists) |
| Game | `NoEndTime` | End time is null or ≤ Unix epoch |
| Game | `InvalidMods` | Contains SuddenDeath, Perfect, Relax, Autoplay, or Relax2, or an invalid lazer mod |
| Game | `RulesetMismatch` | Ruleset differs from tournament |
| Game | `NoScores` | Zero scores present |
| Game | `NoValidScores` | Zero PreVerified or Verified scores |
| Game | `LobbySizeMismatch` | Valid score count is odd or does not match lobby size |
| Game | `InvalidScoringType` | Not ScoreV2 or Lazer |
| Game | `InvalidTeamType` | Unsupported mode for the tournament lobby size |
| Game | `FailedTeamVsConversion` | Unresolved 1v1 opponents |
| Match | `NoEndTime` | End time is null or ≤ Unix epoch |
| Match | `NoGames` | Zero games present |
| Match | `NoValidGames` | Zero PreVerified or Verified games |
| Match | `UnexpectedGameCount` | 1-2 valid games (< 3 required) |
| Match | `NamePrefixMismatch` | Match name does not start with tournament abbreviation |
| Match | `FailedTeamVsConversion` | Unresolved 1v1 opponents |
| Tournament | `NoVerifiedMatches` | No matches with games or no verified matches |
| Tournament | `NotEnoughVerifiedMatches` | Verified match ratio < 80% |

## Warning Flags Reference

| Entity | Warning Flag | Trigger Condition |
|--------|--------------|-------------------|
| Game | `BeatmapUsedOnce` | Beatmap appears only once in tournament (no pool defined) |
| Match | `LowGameCount` | 3-4 valid games |
| Match | `UnexpectedBeatmapsFound` | Non-pooled beatmaps in games after the first 2 |
| Match | `UnexpectedNameFormat` | Match name does not follow `(Team) vs. (Team)` pattern |
| Match | `OverlappingRosters` | Same player appears on both team rosters |

## Status Transitions

| Current Status | Action | New Status |
|----------------|--------|------------|
| None | All checks pass | PreVerified |
| None | Any check fails | PreRejected |
| PreVerified | Manual approval | Verified |
| PreRejected | Manual rejection | Rejected |
| PreRejected | Manual override | Verified |

> [!note]
> Entities with `Verified` or `Rejected` status are locked and will not be re-processed by automated checks unless explicitly overridden.

## FAQ

### How can a human manually mark all entities as Verified?

Most of the manual review process occurs at the `Match` and `Game` levels. For example, if a `Match` has too many invalid games, it will be marked as `PreRejected` and require manual intervention. The same is true for `Game`s.

For `GameScore` entities, there are concrete rules which determine whether it should be `PreRejected`, for example if the `Score` value is below the minimum (and thus very likely comes from a referee in the lobby or other anomaly). It is rare for a `GameScore`'s `PreRejected` flag to be manually overturned.

Additionally, a web interface exists which allows reviewers to mark an entity - and all of its children - as `Verified` or `Rejected`. Generally speaking, if at a glance everything is marked as `PreVerified`, little effort is required to manually approve these submissions as they can be approved in one click.

### In what cases should a human reviewer override a PreRejected status?

One example of where this should happen is [Corsace Open 2023](https://osu.ppy.sh/community/forums/topics/1794106?n=1). This tournament has numerous matches marked as `PreRejected` by the system due to not having matches which consistently use the same prefix. This is a case in which the human reviewer should manually override the system's `PreRejected` status (assuming the `RejectionReason`s are of type `MatchRejectionReason.NamePrefixMismatch`).

![Corsace Open 2023 Example](Attachements/co23-example.png)

More comprehensive considerations for various rejection reasons are documented on the [[Data Verification|Data Verification]] page.
