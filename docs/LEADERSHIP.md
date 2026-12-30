# Leadership features

Weekly reports for alliance leaders, built only from the public `map.sql` and
Discord. The bot never logs in to Travian.

Turn on with `FEATURES` containing `leadership` and `ALLIANCE_TAG` set.
Settings live in `fly.toml` `[env]` (see `.env.example` for the full list).

## Confederation (`CONFED_TAGS`)

`CONFED_TAGS=LGN` adds alliances that share this Discord with `ALLIANCE_TAG`.
Each one has a Discord role named after its tag (`LGN`) and its own rooms
series, `ROOMS_CATEGORY_NAME` plus the tag: "Personal rooms LGN 1",
"Personal rooms LGN 2", ... A category belongs to the longest series name it
matches, so "Personal rooms LGN 1" is never counted as an AXE rooms category.

- Leaders' report, activity scorecard and no-growth alerts: one per alliance,
  main alliance first. An extra alliance with no players in map.sql is skipped.
  The weekly to-do (with "waiting without a role", any confederation role
  counts) is only in the main report.
- Rooms upkeep and newcomer rooms: per alliance, each in its own series. A
  member who already has a room in any series doesn't get a second one.
- Def call helper, player-card neighbours, map watch and `/farms`: all
  alliances together count as "us".
- Player cards and check-ins: any alliance's players and rooms; the card's
  rank and role check use the player's own alliance.
- Push rooms: the "Pushes" category, when the bot creates it, lets every
  alliance's role view and post.
- Badges and the weekly personal-room summaries stay main-alliance only.

## Weekly leaders' report (Sunday 18:00, `REPORT_TZ`)

Posted in `#leadership-reports`. If that channel doesn't exist, the bot creates
it next to `#leadership`, in the same category, with that category's
(leaders-only) permissions.

**Threads**: every report goes into a thread, so the channel stays readable.
The channel gets one short starter line ("📋 Weekly leaders' report ·
20.12.2026 · AXE + LGN, details in the thread 👇") and the full text of every
alliance of the confederation goes into the thread under it:

| Report | Thread name |
| --- | --- |
| Weekly leaders' report (Sun) | `Leaders report DD.MM.YYYY` |
| Activity scorecard (Sun) | `Activity scorecard DD.MM.YYYY` |
| Personal rooms check (Sat, `/leaders rooms`) | `Rooms check DD.MM.YYYY` |
| Map watch + no-growth alerts (daily, after the map fetch) | `Map check DD.MM.YYYY` (one per day, shared) |

The leaders (members with a `LEADER_ROLE_NAMES` role) are added to every
report thread, so it shows in their sidebar; adding doesn't ping them. On
startup the bot also adds them to its report threads that are still open.

A run on a day that already has its thread (e.g. a manual `/leaders report`)
posts into that thread instead of adding a second starter. The bot needs
**Create Public Threads** and **Send Messages in Threads** in
`#leadership-reports`; without them it posts in the channel as before and logs
what is missing.

Sections:

- **In the alliance in game but not on Discord**: alliance players in map.sql
  with no server member whose nickname contains their game name. Players in
  `DISCORD_EXEMPT` (game names, comma-separated; e.g. Discord is blocked in
  their country) are not counted and are named on one line below the list.
- **On Discord but missing the member role**: matched members without
  `MEMBER_ROLE_NAME`.
- **Have the member role but not found in game**: left the alliance, or their
  nickname doesn't contain their game name. Leaders are skipped.
- **No sitter**: alliance players whose name doesn't start a line in
  `#sitter-list` (`Player - Sitter1, Sitter2`, `Player: Sitter`, `@member → Sitter`).
- **Growth**: population change against the daily snapshot from 7 days ago:
  top growers, no growth or shrinking, joined, left. Snapshots are taken after
  every map fetch (daily, 06:00 UTC), so the first comparison appears a week
  after the feature goes live.

Matching, strongest first (case, accents and symbols ignored):

1. an `/admin link` (always wins; a linked member is never guessed),
2. the game name inside the server nickname, username or global name,
3. a **similar-name guess** (`src/utils/nameMatch.js`): same name without
   digits (Jelic76 = jelic), a whole word of the name (Latoya (cynicalnina) =
   Latoya1876!), one name containing the other (Moose = IamMoose), or a typo /
   swapped letters (darcklife = dracklife., David8577 = Davide9577). Only
   among confederation players nobody matched yet, and only when the guess is
   clearly the best one and no other member guesses the same player.

Guesses are listed under "Matched by similar name"; weaker or ambiguous ones
(Evilstratos → EVILAlex?) under "Possible matches, please confirm" and are
not linked. To fix or confirm one, `/admin link` the member to the game name.
The guesses also feed the activity scorecard, def calls and `/player` cards.
New personal rooms still only use exact matches (or the alliance role).

Run now: `/leaders report`.

The Sunday report ends with a weekly to-do: clean up #settle-chief-reserve (`RESERVE_CHANNEL_NAME`), members waiting without the alliance role, copy sitters into the sitter list.

## Personal-room upkeep (Saturday 18:00, `REPORT_TZ`)

Only when `ROOMS_CATEGORY_NAME` is set. A room's owner is the non-leader member
with their own View permission on it.

Discord caps a category at 50 channels, so rooms can span several categories:
`ROOMS_CATEGORY_NAME=Personal rooms` also matches "Personal rooms AXE 1",
"Personal rooms AXE 2" and so on (the base name plus a suffix ending in a
number). All of them count when looking for a member's room. A new room goes
into the first category, top to bottom, with fewer than 50 channels; when all
are full the bot creates the next one ("... AXE 3") right below the last, with
the same permissions.

- Re-sorts each category's rooms alphabetically (rooms never move between categories).
- Lists members with the member role but no room. With `ROOMS_AUTO_CREATE=true`
  it creates up to `ROOMS_AUTO_CREATE_MAX` of them (named after the game name,
  category permissions + the member) with a welcome post.
- Lists rooms whose owner is no longer on the server. Nothing is ever deleted.

Run now: `/leaders rooms`.

## Alliance roles (`ALLIANCE_ROLE_AUTO=true`)

When a member joins, renames, or gets the join role (`JOIN_ROLE_NAME`, e.g.
Sapphire's `Recruit`) and their nickname or username matches a player of one
alliance in map.sql (AXE or a `CONFED_TAGS` alliance), the bot gives them that
alliance's role and removes the join role. It never adds a second alliance
role, never touches leaders, and skips names that fit players of two
alliances. The TotiBot role must sit above the alliance roles and the join role
in the role list.

## Newcomer rooms (`ROOMS_AUTO_CREATE=true`)

A personal room is created right away when:

- a member is given the member role (`MEMBER_ROLE_NAME`), or
- a member joins, or changes nickname/username, and their name matches an
  alliance player in map.sql.

Skipped for leaders, bots and anyone who already owns a room. The room gets the
category's permissions plus the member, is named after the game name, gets a
welcome post, and the category is re-sorted alphabetically.

## Travco push rooms (feature `pushrooms`)

- When TravcoTools posts a **New resource push** embed in `#push-req`
  (`PUSH_FEED_CHANNEL_NAME`), the bot opens a room in the **Pushes** category
  (`PUSH_ROOMS_CATEGORY_NAME`, created if missing, AXE can view and post).
- Members post what they sent; each line is read on its own: `sent 20k`,
  `2000 sent`, `+5k`, `11200`, `Jester sent 10k`, `10k from Jester`. Future
  tense (`will send`) and lines with two amounts are ignored. Editing or
  deleting the message updates the tally.
- Travco **resources sent** embeds in the same channel update the Travco total;
  the room shows Travco + Discord (a shipment reported in both counts twice).
- Rooms stay open past the target until a leader runs `/pushes close`, and are
  never deleted by the bot.
- `/pushes leaderboard [week|month|all]` and `/pushes status` (in a room).

## Activity scorecard (Sunday 18:15, `ACTIVITY_REPORT_CRON`)

Posted in the reports channel, also on demand with `/leaders activity`.

- **Ranking**: every alliance player, best to worst by population growth over the last 7 days (daily map snapshots).
- **No-growth streak**: days in a row without growth; `ACTIVITY_STALL_DAYS` (default 3) or more flags the player.
- **Push**: "sent X" posts in the push rooms. Travco "resources sent" posts are not credited to anyone: their footer is the player the push is for, and they don't say who sent the resources. Someone who only logs sends on Travco shows no push.
- **Def**: Travco "Update troops sent" embeds in `DEF_FEED_CHANNEL_NAME` (default `def-call`, emoji ignored) and `STATIC_DEF_CHANNEL_NAME` (default `static-def`), footer `NAME - Def sent: N`. N is the player's running total for that call, so only the rise in the call's total is added.
- **Status**: 🔴 stalled (or population dropped) and no push/def this week; 🟡 stalled but helping, or slow growth (under a quarter of the alliance median) and not helping; 🟢 otherwise.
- **Warn this week** lists the reds; **Red two weeks in a row** lists players red in last week's scheduled scorecard too (manual runs aren't stored).
- Travco troop-update freshness isn't included: Travco needs a login the bot doesn't have.

The bot needs View + Read History on the def and push feed channels. Only contributions after this feature went live are counted.

## Def call helper (on by default, `DEF_HELPER=false` turns it off)

Only players whose Discord member has a def role count for defence: `DEF_ROLE_NAMES` (default `DEF,Hybrid`, emoji and case ignored, so `DEF🛡` counts and `DEF Commander` doesn't). OFF players are never pinged or listed, and the player card's nearest-defenders line uses the same rule. If nobody on the server has a def role, everyone counts.

For each new Travco def call in the def feed channel, the bot replies with the alliance members who can land in time, split into infantry and cavalry-only, and pings only them (max `DEF_HELPER_MAX_PINGS`, default 25; `DEF_HELPER_PING=false` lists without pinging). ETA = closest village, tribe's main def unit speed (`TRAVIAN_SPEED`, default 1), no Tournament Square or artefacts. Impact times: Discord timestamps, `YYYY-MM-DD HH:MM:SS` / `DD.MM.YYYY HH:MM:SS` in `TRAVIAN_TZ` (default UTC), `HH:MM:SS`, or `in 2h 30m`. If the time can't be read, the closest members are listed without pings, and the raw embed is logged. Calls, who could reach them, who was pinged, and Travco "troops sent" answers are stored (`def_calls`, `def_call_reach`, `def_call_responses`) for later analytics; `/leaders defcalls` shows a summary.

## Map watch (after each daily map fetch, `MAP_WATCH=false` turns it off)

Compares the previous map with the new one and posts in the reports channel: alliance villages lost (destroyed or conquered), sharp population drops (≥`MAP_WATCH_DROP_PCT`% and ≥`MAP_WATCH_DROP_MIN`), enemies that conquered or settled within `MAP_WATCH_RADIUS` (default 15) fields of an alliance village. `FRIENDLY_TAGS` are never flagged, nor are villages that turn Natar (deleted or abandoned accounts). Posts nothing on a quiet day.

## /farms

**Farm page.** `/farms` without coordinates gives the server owner (or `FARM_TOOL_USER_ID`) a private link to a page on the bot's web server with four lists:

- **Raid plan**: which farms to loop every N minutes with the troops you enter, ranked by loot per troop tied up. A farm needs `floor(round trip / N) + 1` waves out at once.
- **To add**: villages in no farmlist, small and quiet for 5+ days, or marked "No troops" after scouting.
- **To scout**: bigger villages (100+ population by default) or quiet for only 3 or 4 days.
- **Fix lists**: farms where troops died, the player grows again, raids come back full, or raids come back empty.

Data comes from Travco (`TRAVCO_USERNAME` / `TRAVCO_PASSWORD` secrets, `TRAVCO_FARMLIST` = the name in the Travco farmlist URL): the raid export (last 14 days) and the inactive search. It is read after each daily map fetch, and the owner gets a direct message with what is new. The bot never opens the game and never sends raids. Raid numbers are only as fresh as the last farmlist upload to Travco.

The link holds a random key. `/farms new_link:True` replaces it. `PUBLIC_URL` overrides the default `https://<fly app>.fly.dev`.

**Search.** `/farms x y [radius] [max_pop] [days]`: villages of players whose population hasn't grown for `days` (default 3) daily snapshots, nearest first, alliance and `FRIENDLY_TAGS` excluded. Needs days+1 daily snapshots.

## Player cards (`/player`, leaders)

`/player view name:<player> [post]` (autocomplete) or tag the bot with a player name (`@TotiBot Jester`, leaders only) shows a card: tribe, village count, population, 7/30-day growth, no-growth streak, rank in the alliance, last 4 weekly scorecard statuses, push and def totals, def calls answered vs. reachable, Discord account / role / room, latest check-in, leader notes. `/player note name:<player> text:<note>` adds a note.

Check-ins: a message in a personal room with at least 3 template lines (Still playing, Hours per day, Sitter 1/2, You sit for, Online hours, Nationality/languages, In Travco) is saved for that player (📋 reaction), with a link back to the message and its screenshot count. Edits re-save it; older check-ins are kept.

The card also shows (all filled automatically unless noted):

- **Key villages** only: capital (👑) and hammer village(s) (⚔️), with population and the date each was settled or conquered (from comparing each day's map with the day before). Set by a leader with `/player set name:<player> capital:35|10 hammers:"36|12, 40|8" croppers:"15c (40|22)"`, or by the player adding `Capital: x|y` and `Hammer: x|y` lines to their check-in. map.sql has no capital flag or field types, and Travco needs a login, so the bot can't read them itself. Expansion: new villages in the last 30 days.
- **Distance to core** (`ALLIANCE_CORE`, default 43|20) from the capital, or from the biggest village while no capital is set. **Nearest alliance players** to that same village, with how long their slowest def unit takes to walk there from their closest village.
- **Alliance**: in the alliance since (date) and where they came from, from daily map history.
- **Weekly rank**: population and contribution (push + def) rank, ▲/▼ against the week before. Saved with the Sunday scorecard.
- **Badges**: 🌾 top pusher, 🛡️ top defender, 🚀 fastest grower, awarded each Sunday.
- **Discord**: join date, and chat activity (messages in 7 / 30 days, last message). Counted from the day this was deployed.
- **Sitters**: who sits them and who they sit for, from check-ins (theirs and others'). ⚠️ marks a sitter with 3+ days of no growth or 7+ days silent on Discord.

**No-growth alert**: after each daily map fetch, alliance players who reach `ACTIVITY_STALL_DAYS` (3) days without growth are posted in `#leadership-reports`, once per stall, with who they sit for.

**Weekly summary**: every Sunday after the scorecard, the rooms listed in `PLAYER_SUMMARY_ROOMS` (default `1clown1wannabe`) get that player's week: growth, ranks, push/def, status, badges. `/player summary name:<player>` previews it privately for anyone.

## Bot permissions

View Channels, Send Messages, Embed Links, Read Message History, Manage
Messages, Manage Channels, Manage Roles. No Administrator. The bot's role also
needs View on the Admin category (for `#leadership`, `#sitter-list`,
`#leadership-reports`, plus Create Public Threads and Send Messages in Threads
there for the report threads) and on the personal-rooms category.

Invite URL (replace `CLIENT_ID`):

```
https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot+applications.commands&permissions=268528656
```

Developer Portal → Bot: turn on **Server Members Intent** and **Message Content
Intent** (needed to read the sitter list).

## Switching the bot to a new server

```bash
fly secrets set GUILD_ID=<new server id>   # restarts the bot
```

With `AUTO_DEPLOY_COMMANDS=true` the slash commands register in the new server
on startup. Then, in Discord:

- `/admin set-server url:https://ts8.x1.europe.travian.com` (the saved server
  URL from the old round wins over `TRAVIAN_SERVER_URL`)
- `/admin reset-round` then `/admin fetch-map`
- `/leaders report` to check the output

## Travco call rooms (feature `travcothreads`)

Every Travco def call and static def gets its own room (a text channel), so calls show in the
channel list instead of hiding in threads, and everything about one call sits
together.

- When Travco posts a new call in a feed channel (`TRAVCO_THREAD_CHANNELS`,
  default `def-call,static-def`), TotiBot creates a room for it in
  the `Def calls` category (`TRAVCO_ROOMS_CATEGORY_NAME`, created if missing,
  next to the feed's category; `Def calls 2`... once one holds 50 rooms),
  named after the call and village (e.g. `def-43-20-natars`,
  `perma-61-29-eros`). It reposts Travco's message
  there, deletes the original and leaves a one-line pointer in the feed
  channel (`🛡️ New defense call · (43|20) Natars → #def-43-20-natars`).
  Link buttons are kept; Travco's pings are not repeated.
- A room is visible to whoever can see its feed channel (so rooms of a
  leaders-only feed stay leaders-only), and they can talk in it.
- Follow-ups for the same village ("Update troops sent", in-between
  updates...) go into the same room, and the pointer line shows the latest
  total and how many updates came in. A repeat call for a village joins its
  room while the room had activity in the last `TRAVCO_THREAD_REUSE_HOURS`
  (default 48); after that a new room opens.
- The def call helper's "who can land in time" reply goes into the room, so
  its pings land there.
- A room with no message for `TRAVCO_ROOM_DELETE_HOURS` (default 48, 0 =
  never) is deleted by an hourly check, and its pointer line ends with
  "room closed".
- Incoming attacks are left out by default: an enemy op would open a room for
  every attacked village, so Travco's posts stay in `#incoming`. Rooms made
  for incomings before this change are deleted by the hourly check like any
  other room.
- Push requests are left out by default: each one already gets its own push
  room (feature `pushrooms`), so Travco's posts stay in `#push-req`.
- `/leaders travco-threads [limit]` moves the Travco posts already in the
  channels (last 100 each, oldest first) and TotiBot's replies to them.
- `TRAVCO_CALL_MODE=threads` brings back the old behaviour: one thread per
  call under its feed channel (with `push-req` and `incoming` in the default channel list,
  and everyone who can land a def call added to its thread). Threads then
  auto-archive after `TRAVCO_THREAD_ARCHIVE_MINUTES` (default 4320 = 3 days).

TotiBot needs, in each feed channel: View Channel, Send Messages, Manage
Messages, Read Message History, plus Manage Channels on the server (rooms
mode) or Create Public Threads and Send Messages in Threads (threads mode).
Without them it leaves the posts where they are and logs what's missing.

## Tournament Square from Travco

The def call helper counts each village's Tournament Square, read from
Travco's village export (`ts_percentage`: 100 = none, +20% per level). The
part of a trip beyond `TS_THRESHOLD` fields (default 20) is sped up, and each
player is listed from their fastest village. Lines with a TS show `TS 300%`.

- Set the Travco login as Fly secrets (never in fly.toml):
  `fly secrets set TRAVCO_USERNAME=... TRAVCO_PASSWORD=...`, and
  `TRAVCO_GROUP` (fly.toml, `axe-vikings`).
- The bot syncs on startup when its data is over a day old, and after each
  daily map fetch. `/leaders travco-sync` fetches now (reply only you see).
- Data is kept in `travco_villages` (per village, hidden; nothing is posted).
  Only villages whose owners keep Travco updated have a TS value.

## Automatic translation (`AUTO_TRANSLATE_CHANNELS`)

Messages in another language get a silent reply with the English text, only in
the channels listed in `AUTO_TRANSLATE_CHANNELS` (comma separated, emoji in
channel names don't matter, threads count as their channel), and in every room
of the categories in `AUTO_TRANSLATE_CATEGORIES`, also rooms opened later
("Def calls" covers "Def calls 2"). Both empty = off. Needs a key
(below) and View Channel + Send Messages + Read Message History there.

- With the `ANTHROPIC_API_KEY` secret, Claude (`AUTO_TRANSLATE_MODEL`, default
  `claude-haiku-5-5`) translates, with Travian terms in its instructions and up
  to 6 earlier messages from the last hour as context. If it fails, or without
  that key, DeepL (`DEEPL_API_KEY`) does. `/translate` and flag reactions always
  use DeepL.
- Plainly English messages are recognised locally and never sent to either.
  Everything else is, so don't list channels with private information.
- At most `AUTO_TRANSLATE_DAILY_CHARS` characters a day (default 15000, counted
  from zero again after a restart) so `/translate` and flag reactions keep some
  of the DeepL allowance.
- `/leaders translate-today [channel]` posts the English text of today's earlier
  messages as one silent post in that channel. Running it again only adds what
  isn't translated yet.
- Deleting the original message deletes the translation (until a restart).
  Edits are not translated again.
