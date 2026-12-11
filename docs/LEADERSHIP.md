# Leadership features

Weekly reports for alliance leaders, built only from the public `map.sql` and
Discord. The bot never logs in to Travian.

Turn on with `FEATURES` containing `leadership` and `ALLIANCE_TAG` set.
Settings live in `fly.toml` `[env]` (see `.env.example` for the full list).

## Weekly leaders' report (Sunday 18:00, `REPORT_TZ`)

Posted in `#leadership-reports`. If that channel doesn't exist, the bot creates
it next to `#leadership`, in the same category, with that category's
(leaders-only) permissions.

Sections:

- **In the alliance in game but not on Discord**: alliance players in map.sql
  with no server member whose nickname contains their game name.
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

Matching uses the **server nickname** (display name), ignoring case, accents
and symbols, the same way as `/admin sync-members`.

Run now: `/leaders report`.

## Personal-room upkeep (Saturday 18:00, `REPORT_TZ`)

Only when `ROOMS_CATEGORY_NAME` is set. A room's owner is the non-leader member
with their own View permission on it.

- Re-sorts the category's rooms alphabetically.
- Lists members with the member role but no room. With `ROOMS_AUTO_CREATE=true`
  it creates up to `ROOMS_AUTO_CREATE_MAX` of them (named after the game name,
  category permissions + the member) with a welcome post.
- Lists rooms whose owner is no longer on the server. Nothing is ever deleted.

Run now: `/leaders rooms`.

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
- At the target the room posts a closing message and is renamed `done-…`.
  Rooms are never deleted by the bot.
- `/pushes leaderboard [week|month|all]` and `/pushes status` (in a room).

## Bot permissions

View Channels, Send Messages, Embed Links, Read Message History, Manage
Messages, Manage Channels, Manage Roles. No Administrator. The bot's role also
needs View on the Admin category (for `#leadership`, `#sitter-list`,
`#leadership-reports`) and on the personal-rooms category.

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
