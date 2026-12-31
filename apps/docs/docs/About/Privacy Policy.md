While the osu! Tournament Rating (o!TR) platform does not directly solicit personal information from individuals, we do use and collect some data in order to provide our services. Users[^1] who log into our website using the [osu!](https://osu.ppy.sh/) OAuth platform have a different amount of data collected than players[^2].

## Overview

When we process osu! match data, we create a player profile for each participant who does not already have one in our database. We associate this profile with their osu! ID. A player becomes a user when they log in to our platform for the first time. If you do not already have a player profile when you first log in, we create one for you along with your user profile.

By logging in to our platform, you are consenting to the data which is collected below in the [[#Users]] section.

> [!important]
> Your player profile is associated with your osu! ID. Deleting your user profile does not delete your player profile. Please see [[#Data Deletion]] for more information.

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

Upon logging into the platform using osu! OAuth, we create a user profile for you if it doesn't exist. If you do not have any data in our system at the time of logging in, a [[#Players|player]] profile is created for you simultaneously. We associate the following information with your user profile:

- Your IP address and your browser's user agent, which we use for [session management](https://www.better-auth.com/docs/reference/security#ip-address-headers) and rate limiting
- osu! API access and refresh tokens, so that we can fetch data on your behalf
- The name, prefix, and hash of each o!TR API key you create
- Last login date
- Your osu! friends and mutuals, if you have synced your friends list with us
- Data you submit to us voluntarily, including:
    - The criteria and osu! IDs you submit to our [[Registrant Filtering]] tool, as well as the results for each player
    - Tournaments, matches, and data reports you submit to us
- For admins, a record of changes made to tournaments, matches, games, scores, beatmaps, and other data on our platform, including deletions
- Your user settings and preferences

We also keep a record of the days on which you use our website while logged in. We store your player ID and the date so that we can determine how many players use our website each month.

## Cookies

We use basic, mandatory cookies to provide users basic services, such as to store user sessions. If we didn't, users would be forced to log in each time they visit the site which doesn't align with the experience we wish to provide.

## Data Storage

All data is stored within the United States of America.

## Logging

We log the following information to provide our services:

- Requests you make to our website and API. This includes normal browsing activity, regardless of whether you are logged in. Logging out does not remove your information from previous logs. These logs may include the following:
    - A "Trace ID" and "Span ID" which allow us to associate your request with database queries when diagnosing performance issues
    - Your osu! username, player ID, or user ID, if available
    - The ID of the API key used, for API requests
    - Up to the first 200 characters of the data you submit with your request, such as filter criteria and osu! IDs
    - A source ID derived from your IP address. This ID changes each day at midnight UTC and allows us to identify requests from the same source without storing the IP address in the log.
    - Request metadata, such as endpoint, response code, response time, and other relevant, non-identifying information
    - Timestamp
- Errors and warnings, including those we encounter when processing API requests.

We store these logs separately from our database.

## Data Access

These users have elevated access to system data[^3]:

- [Stage](https://osu.ppy.sh/users/8191845) (Superadmin, full access to all systems)
- [Convex](https://osu.ppy.sh/users/11292327) (Read-only access to production database & logs)

## Data Deletion

If you wish to delete your o!TR account, you may do so by selecting "Delete my account" on the [Settings](https://otr.stagec.net/settings) page. Upon confirmation, we permanently delete your user profile, your settings, and your synced friends list. We also delete your sessions, the osu! API access and refresh tokens we store on your behalf, and any o!TR API keys you have created.

Deleting your o!TR account has no effect on your osu! account. Your [[#Players|player profile]] will remain publicly available on our website, as will your tournament history, scores, and ratings.

We retain any tournaments, matches, and data reports you have submitted to us, as well as any filter reports you have generated. For example, if you have included a filter report ID in your tournament's forum post, anyone with that ID can still [look up the report](https://otr.stagec.net/tools/filter-reports) and download the results as a CSV file without logging in.

For auditing purposes, we keep a private record of your player ID along with the type and ID of each submission. Deleting your account does not remove previous [[#Logging|log entries]] or our record of the days you used the website while logged in.

Data is re-fetched from relevant services periodically in order to update your username and other basic profile information. If your osu! account is deleted or otherwise inaccessible via the [osu! API](https://osu.ppy.sh/docs/index.html), we will no longer update your information on our end.

## Data Distribution

We do not sell, share, or distribute your information to third parties except as described in this policy.

### Compliance

We periodically archive and share a subset of our data publicly, specifically for the purpose of complying with [rules](https://osu.ppy.sh/wiki/en/Tournaments/Official_support#programs) outlined by the [osu! Tournament Committee](https://osu.ppy.sh/wiki/en/People/Tournament_Committee). This includes, but is not limited to:

- Match and player data fetched from the [osu!](https://osu.ppy.sh/docs/index.html) and [osu!track](https://github.com/Ameobea/osutrack-api) APIs.

We do not include filter reports, individual filtering results, or the private record of your submissions in our [public database replicas](https://data.otr.stagec.net/).

### Donations

Users who choose to donate via [Buy Me a Coffee](https://buymeacoffee.com/stagecodes) will have their personal information processed by Buy Me a Coffee and Stripe. That personal information will be stored in accordance with their policies and is not stored by us.

[^1]: A user is an osu! user who has logged into our platform via osu! OAuth.
[^2]: A player is an osu! user whose data we store, regardless of whether they have logged into our platform.

[^3]: See [[Team]] for more information on member roles.
