---
name: pull-request
description: Rules for opening a pull request in otr. Use whenever you open a pull request, or edit an existing pull request's title or description. Covers the independent review to run first, the title, the description template, labels, and the signature.
---

# Opening a pull request

The reviewer judges what the software now does. They do not walk through the
code. Write for that reader.

## Independent review

Before you open a pull request, have the `reviewer` agent check your finished
work once. It starts with a fresh context, so it doesn't share the reasoning
that led you to your mistakes.

1. Finish the work and get the tests passing first, without weakening any.
   A test that also fails on `master` is the exception: leave it, as the
   `testing` skill describes.
2. Start the `reviewer` agent. Give it the requirement exactly as the user
   wrote it, plus the full text of any issue it references, and the base
   branch. Don't summarize the requirement, and don't tell it what you think
   is risky or already fine. If you can't start agents, run it headless
   instead: `claude -p --agent reviewer "<the same prompt>"`.
3. Fix each finding you agree with, then re-run the affected tests. When you
   disagree with a finding, keep it and record why. Run only one round of
   review; don't send the fixes back for another.
4. List every finding under `## Review`, most severe first, in plain language:
   `- High: rejecting a match left its scores verified (fixed)`, or
   `(declined: reason)` for one you did not fix. Write `- None found` when the
   reviewer reported nothing. Never list a review you did not run. When you
   edit the description of a pull request opened before this step existed,
   write `- Not run: opened before reviews were required`.

A hook blocks `gh pr create` and `gh pr edit` when the description has no
`## Review` section, so a pull request can't skip this step.

## Title

The title follows the commit format in the root `AGENTS.md` and becomes the
release entry. Mark a breaking change to the public API or a shared contract
with `!`, as in `feat(web)!: ...`. Do not use a `BREAKING CHANGE:` footer.

## Description

- Follow `.github/pull_request_template.md`. Keep the text under 150 words in
  total, not counting the template's comments or the `## Tests changed` and
  `## Review` lists.
- Describe behavior and outcomes in plain language: what a user, admin, or
  operator now sees or can do, and why. Leave out file paths, function names,
  diffs, and step-by-step implementation detail; the diff already shows those.
- Never link to files, lines, or commits. Link only to pages on the site or
  the docs.
- Under Testing, say in a sentence or two what you confirmed works, and which
  new tests you saw fail first. Do not paste commands or logs. Under Deploy
  risk, name any migration, data rewrite, or contract change, or write "None".
- Under Tests changed, list every existing test you changed or deleted, and
  why the task required it. Write `- None` if no existing test changed. CI
  fails the pull request when it changes an existing test and the section has
  no other bullet. That includes later pushes: when a fix after review or CI
  must edit a test because the task changed that behavior, add its bullet. A
  red run is never that reason. Ask the user before a CI fix edits a test the
  task did not change. The `testing` skill has examples.
- Write the `## Changelog` bullets as described under Changelog below.
- Sign the description after `<!-- changelog:end -->` as specified under
  Signature in the root `AGENTS.md`.
- Do not capture or attach screenshots, or any other screenshot evidence.
  Reviewers judge visual changes on a `preview` deployment.
- Accuracy beats completeness. Never claim something was checked unless it
  was.

## Changelog

The bullets under `## Changelog` become the release notes, and the site's
[changelog](https://otr.stagec.net/changelog) shows them to players, admins,
and API users. They have not read the pull request. Write `- None` when none
of them would notice the change. Keep the `<!-- changelog:end -->` marker.
`.github/scripts/release-notes.ts` checks the format.

How to write a bullet:

- Start with a past-tense verb that says what kind of change it is: Added,
  Redesigned, Updated, Improved, Changed, Removed, Disabled, Restored, or
  Fixed. Avoid verbs that hide the change, such as Preserved, Clarified,
  Kept, Identified, or Prevented.
- For a fix, describe the problem as people saw it, and where: "Fixed
  tooltip text contrast in the light theme." Don't write only the cause or
  the new behavior.
- When the first sentence doesn't say what happens now, add a second one that
  does: "They now appear in a `No start time` group at the end of the list."
- Give the exact numbers, limits, and exceptions: "Bronze II now starts at
  200 TR instead of about 133 TR."
- Name things as the site does, and explain a term the site doesn't show.
  Link the page the change is on. Put labels, endpoints, and fields in
  backticks.
- End every bullet with a period, sub-bullets included.
- Write one bullet per change. Put its details in sub-bullets: the places it
  affects, the parts of a large change, and the API endpoints and fields.
- Put changes that break API users first, then additions and other changes,
  then fixes, then internal changes. Name the endpoint and exactly what it no
  longer returns or accepts. Don't add headings, because the check rejects
  them.

| Instead of                   | Write                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fixed match sorting.         | Fixed matches with no start time being listed under the current date on the tournament page. They now appear in a `No start time` group at the end of the match list. |
| Improved audit log accuracy. | Fixed audit cascade banners showing mismatched counts, such as `993 of 8 games`.                                                                                      |
| Preserved score overrides.   | Added separate raw score and score override fields to the admin score editor. Re-fetching a match no longer wipes an admin's score override.                          |

A large change with its details:

```markdown
- Redesigned the tournament page match list.
  - Matches are grouped by weekend, with each group's dates in its header.
  - Each match row shows its scoreline, winning team first.
  - Every game shows a verification pip, even on large matches.
```

The changelog page sorts bullets into tabs by their words. "API" or an
endpoint such as `GET /leaderboard` puts a bullet on the API tab, and on the
Website tab too when it links a page or names the site. "processor",
"replay", or "starting rating" puts it on the Processor tab, so name the
processor in every processor change. Every other bullet is on the Website tab.

## Labels

CI adds an `app:<name>` label for each app whose files the pull request
changes. Do not add them by hand. Add `preview` when the change needs a
running site to judge, such as new behavior, data flows, or a visual change.
Add `meta:breaking-change` when the pull request breaks the public API, a
database contract, or another consumer.
