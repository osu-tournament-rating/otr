osu! Tournament Rating (o!TR) uses public osu! data to rate tournament players. A player can have a public profile without ever signing in. Users who sign in with [osu!](https://osu.ppy.sh/) also have an o!TR account.

## Overview

o!TR uses each player's osu! ID to link their profile to tournament matches and scores. When a player first signs in, o!TR links their account to their existing profile or creates a profile for them.

By signing in, you consent to the collection of the data listed under [[#Users]].

> [!important]
> Deleting your o!TR account leaves your public player profile in place. See [[#Data Deletion|what o!TR deletes and keeps]].

### Players

Players are defined as osu! users whose data is stored by us, regardless of whether they have logged into our platform. Player profiles are accessible to the public and are searchable.

The following information is stored for all player profiles, provided we are able to fetch it via osu! and/or osu!track.

- Publicly-available osu! profile information, such as:
    - ID
    - Username
    - Country code
    - Performance points
    - Global and country ranks
- Publicly-available information provided by [osu!track](https://ameobea.me/osutrack/), such as historical global rank
- Publicly-available osu! match data, such as scores set in matches submitted to us.

By processing this data, we are able to build relationships between you, other users, tournaments, matches, and so on. As an example, we are able to identify:

- Which osu! tournaments, matches, and games you have participated in
- Which scores you have set in these games
- Various metrics regarding the above, including:
    - Your performance in tournaments
    - Who you play tournaments with most frequently

### Users

When you sign in with osu! OAuth, o!TR collects or stores the following information as you use your account:

- Session details, including your IP address and browser's user agent, for [session management](https://www.better-auth.com/docs/reference/security#ip-address-headers) and rate limiting
- osu! access and refresh tokens so o!TR can fetch data on your behalf
- The name, prefix and hash of each o!TR API key you create
- Your last sign-in date, account settings and any osu! friends list you sync
- Your [[Registrant Filtering|registrant filter]] criteria, the osu! IDs you enter and each player's result
- Tournaments, matches and data reports you submit
- For admins, a history of edits and deletions

To count monthly active users, o!TR records your player ID and each day you use the site while signed in.

## Cookies

We use basic, mandatory cookies to provide users basic services, such as to store user sessions. If we didn't, users would be forced to log in each time they visit the site which doesn't align with the experience we wish to provide.

## Data Storage

All data is stored within the United States of America.

## Logging

o!TR logs website and API requests, errors and warnings separately from the application database. This includes requests from visitors who have not signed in. Signing out does not change earlier log entries.

Request logs can include:

- The time, endpoint, response code and response time
- Trace and span IDs that help diagnose slow requests and database queries
- Your osu! username, player ID or account ID for authenticated requests
- The ID of the API key used for a request
- The first 200 characters of a request's input, which can include filter criteria and player IDs
- A source ID derived from your IP address that changes daily at midnight UTC and helps detect excessive requests

## Data Access

These users have elevated access to system data[^1]:

- [Stage](https://osu.ppy.sh/users/8191845) (Superadmin, full access to all systems)
- [Convex](https://osu.ppy.sh/users/11292327) (Read-only access to production database & logs)

## Data Deletion

To delete your o!TR account, open [Settings](https://otr.stagec.net/settings), select **Delete my account** and confirm. This action is permanent. It does not delete your osu! account.

### What o!TR deletes

o!TR deletes your account, sessions, stored osu! access and refresh tokens, o!TR API keys, account settings and synced friends list.

### What o!TR keeps

- Your player profile, tournament history, scores and ratings stay public.
- Anyone with a filter report ID can still [look up the report](https://otr.stagec.net/tools/filter-reports) and download the player results as a CSV file without signing in.
- o!TR keeps the tournaments, matches and data reports you submitted. For audits, o!TR privately links your player ID to the type and ID of each submission, including filter reports.
- Deleting your account does not erase earlier request logs or the daily activity records linked to your player ID.

o!TR continues to refresh public profile details such as your username. If the [osu! API](https://osu.ppy.sh/docs/index.html) can no longer return your profile, o!TR stops updating it.

## Data Distribution

o!TR does not sell your information or share it with third parties except as described in this policy.

### Compliance

o!TR publishes [database replicas](https://data.otr.stagec.net/) to comply with the [osu! Tournament Committee](https://osu.ppy.sh/wiki/en/People/Tournament_Committee) [rules](https://osu.ppy.sh/wiki/en/Tournaments/Official_support#programs). These replicas include match and player data from [osu!](https://osu.ppy.sh/docs/index.html) and [osu!track](https://github.com/Ameobea/osutrack-api). They exclude filter reports, individual filter results and the private audit records that link submissions to player IDs.

### Donations

Users who choose to donate via [Buy Me a Coffee](https://buymeacoffee.com/stagecodes) will have their personal information processed by Buy Me a Coffee and Stripe. That personal information will be stored in accordance with their policies and is not stored by us.

[^1]: See [[Team]] for more information on member roles.
