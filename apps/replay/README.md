# otr-replay

`otr-replay` reproduces osu! Tournament Rating (o!TR) player ratings as they were at a certain timestamp provided as input to this application.

Given a UTC timestamp, the program lists the public `otr-public-replica` bucket
directly through the Google Cloud Storage JSON API. It downloads the newest
replica at or before that time, verifies its SHA-256 checksum, and imports it
into a temporary PostgreSQL container. It runs the processor release available
when the replica was taken, [reconciles decay](https://docs.otr.stagec.net/steps-to-generate-ratings#decay-reconciliation),
and writes the ratings to a CSV file.

No Google Cloud credentials are required. The [o!TR dataset terms of use](https://storage.googleapis.com/otr-public-replica/terms-of-use.txt)
apply to the public replicas.

`otr-replay` lives in the `apps/replay` folder of
[otr](https://github.com/osu-tournament-rating/otr). It was previously
developed in its own [otr-replay](https://github.com/osu-tournament-rating/otr-replay)
repository, which no longer receives updates.

## Processor releases

The processor has been part of [otr](https://github.com/osu-tournament-rating/otr)
(`apps/processor`) since 2026-10-08, so its releases are otr releases, tagged
`YYYY.MM.DD`, or `YYYY.MM.DD.N` for later releases on the same day. Only a release
that changed the processor publishes a `stagecodes/otr-processor` image, and only a
release with both a GitHub release and that image counts; any other release left the
previous processor release in effect. A release becomes available at the later of its
GitHub publication and its image push.

Earlier releases, up to `2026.08.16`, come from the processor's former
[otr-processor](https://github.com/osu-tournament-rating/otr-processor) repository.
Some older otr releases share a tag with one of them, such as `2026.08.16`; the
image of that name belongs to otr-processor, so its release is the one used.

## Prerequisites

- [Docker](https://www.docker.com/get-started/)
- [uv](https://docs.astral.sh/uv/)

## Usage

Clone otr, then run the program from its `apps/replay` folder with the UTC
timestamp at which the tournament closed registrations, or another timestamp the
ratings were taken from:

```sh
git clone --depth 1 https://github.com/osu-tournament-rating/otr.git
cd otr/apps/replay
uv run otr-replay --as-of 2026-06-27T23:59
```

`--as-of` expects a timestamp in this format: `YYYY-MM-DDTHH:MM[:SS][Z]`. `:SS`
and the trailing `Z` are optional, and the timestamp is always interpreted as
UTC — so a public replica timestamp such as `2026-08-08T00:06:13Z` can be
pasted as-is.

## Output

Two files are written to the working directory and never overwritten:

- `otr-replay_<timestamp>.csv` with the columns `osu_id`, `username`, `ruleset`,
  `rating`, and `volatility`. `<timestamp>` is the `--as-of` value, e.g.
  `otr-replay_20260627T235900Z.csv`.
- A matching `.metadata.json` which records the inputs — replica snapshot, processor release and the repository it came from, image digests — plus checksums and reconciliation counts for auditing.

## License

MIT, unlike the rest of otr. See `LICENSE` in this folder.
