// Settings for the leadership features (weekly leaders' report, personal-room
// upkeep, alliance population history). Everything comes from env vars so a
// deployment can be pointed at a different alliance without code changes.

function list(raw, fallback) {
  const value = raw == null || raw.trim() === '' ? fallback : raw;
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

function flag(raw) {
  return ['1', 'true', 'yes', 'on'].includes(String(raw ?? '').trim().toLowerCase());
}

function parseCore(raw) {
  const m = String(raw ?? '').match(/(-?\d{1,3})\s*[|,]\s*(-?\d{1,3})/);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

export function leadershipConfig(env = process.env) {
  return {
    // In-game alliance tag as it appears in map.sql (case-insensitive).
    allianceTag: (env.ALLIANCE_TAG ?? '').trim(),
    // Discord role every alliance member has.
    memberRoleName: (env.MEMBER_ROLE_NAME ?? '').trim() || (env.ALLIANCE_TAG ?? '').trim(),
    // Roles that count as leadership: they see every personal room and are
    // never treated as a room's owner.
    leaderRoleNames: list(env.LEADER_ROLE_NAMES, 'Cesar,Imperators'),
    // Game names of players who can't join Discord (e.g. Discord is blocked in
    // their country). Listed apart in the report instead of "not on Discord".
    discordExempt: list(env.DISCORD_EXEMPT, ''),
    reportsChannelName: (env.REPORTS_CHANNEL_NAME ?? 'leadership-reports').trim(),
    // When the reports channel is missing it is created next to this channel,
    // inheriting its category's (leaders-only) permissions.
    leadershipChannelName: (env.LEADERSHIP_CHANNEL_NAME ?? 'leadership').trim(),
    reserveChannelName: (env.RESERVE_CHANNEL_NAME ?? 'settle-chief-reserve').trim(),
    sitterChannelName: (env.SITTER_CHANNEL_NAME ?? 'sitter-list').trim(),
    roomsCategoryName: (env.ROOMS_CATEGORY_NAME ?? '').trim(),
    roomsAutoCreate: flag(env.ROOMS_AUTO_CREATE),
    roomsAutoCreateMax: Number.parseInt(env.ROOMS_AUTO_CREATE_MAX ?? '5', 10) || 5,
    timezone: (env.REPORT_TZ ?? 'Europe/Sofia').trim(),
    // node-cron expressions, evaluated in `timezone`.
    reportCron: (env.LEADERS_REPORT_CRON ?? '0 18 * * 0').trim(), // Sunday 18:00
    roomsCron: (env.ROOMS_UPKEEP_CRON ?? '0 18 * * 6').trim(),    // Saturday 18:00
    activityCron: (env.ACTIVITY_REPORT_CRON ?? '15 18 * * 0').trim(), // Sunday 18:15
    // Days in a row without population growth before a player is flagged.
    stallDays: Number.parseInt(env.ACTIVITY_STALL_DAYS ?? '3', 10) || 3,
    defFeedChannelName: (env.DEF_FEED_CHANNEL_NAME ?? 'def-call').trim(),
    pushFeedChannelName: (env.PUSH_FEED_CHANNEL_NAME ?? 'push-req').trim(),
    // Alliance core "x|y" for the player cards' distance line.
    core: parseCore(env.ALLIANCE_CORE),
    // Personal rooms that get the weekly summary (room names, comma separated).
    summaryRooms: list(env.PLAYER_SUMMARY_ROOMS, '1clown1wannabe'),
    historyRetainDays: Number.parseInt(env.POP_HISTORY_DAYS ?? '120', 10) || 120,
  };
}
