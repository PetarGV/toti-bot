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
  const cfg = {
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
    // Give the alliance role (AXE, LGN...) to members whose name matches a
    // player of that alliance, and take away the join role (JOIN_ROLE_NAME).
    allianceRoleAuto: flag(env.ALLIANCE_ROLE_AUTO),
    joinRoleName: (env.JOIN_ROLE_NAME ?? '').trim(),
    roomsAutoCreateMax: Number.parseInt(env.ROOMS_AUTO_CREATE_MAX ?? '5', 10) || 5,
    timezone: (env.REPORT_TZ ?? 'Europe/Sofia').trim(),
    // node-cron expressions, evaluated in `timezone`.
    reportCron: (env.LEADERS_REPORT_CRON ?? '0 18 * * 0').trim(), // Sunday 18:00
    roomsCron: (env.ROOMS_UPKEEP_CRON ?? '0 18 * * 6').trim(),    // Saturday 18:00
    activityCron: (env.ACTIVITY_REPORT_CRON ?? '15 18 * * 0').trim(), // Sunday 18:15
    // Days in a row without population growth before a player is flagged.
    stallDays: Number.parseInt(env.ACTIVITY_STALL_DAYS ?? '3', 10) || 3,
    defFeedChannelName: (env.DEF_FEED_CHANNEL_NAME ?? 'def-call').trim(),
    // Permanent def calls; their "troops sent" posts count as def too.
    staticDefChannelName: (env.STATIC_DEF_CHANNEL_NAME ?? 'static-def').trim(),
    pushFeedChannelName: (env.PUSH_FEED_CHANNEL_NAME ?? 'push-req').trim(),
    // Alliance core "x|y" for the player cards' distance line.
    core: parseCore(env.ALLIANCE_CORE),
    // Personal rooms that get the weekly summary (room names, comma separated).
    summaryRooms: list(env.PLAYER_SUMMARY_ROOMS, '1clown1wannabe'),
    historyRetainDays: Number.parseInt(env.POP_HISTORY_DAYS ?? '120', 10) || 120,
  };
  // Confederation: other alliances that share this Discord (CONFED_TAGS).
  // Each one has a Discord role named after its tag and its own personal-rooms
  // series ("<ROOMS_CATEGORY_NAME> <TAG> 1", "... 2"). The main alliance is
  // always first.
  const primary = cfg.allianceTag;
  const extra = list(env.CONFED_TAGS, '')
    .filter(t => !primary || t.toLowerCase() !== primary.toLowerCase());
  cfg.confedTags = extra;
  cfg.allianceTags = [primary, ...extra].filter(Boolean);
  cfg.units = cfg.allianceTags.map(tag => ({
    tag,
    memberRoleName: tag === primary ? cfg.memberRoleName : tag,
    roomsCategoryName: tag === primary ? cfg.roomsCategoryName : (cfg.roomsCategoryName ? `${cfg.roomsCategoryName} ${tag}` : ''),
  }));
  cfg.memberRoleNames = cfg.units.map(u => u.memberRoleName).filter(Boolean);
  cfg.roomsCategoryNames = cfg.units.map(u => u.roomsCategoryName).filter(Boolean);
  return cfg;
}

// The config narrowed to one alliance of the confederation: allianceTag,
// memberRoleName and roomsCategoryName are that alliance's. Everything that
// is about the whole confederation (allianceTags, units, ...) stays.
export function unitConfig(cfg, unit) {
  return { ...cfg, allianceTag: unit.tag, memberRoleName: unit.memberRoleName, roomsCategoryName: unit.roomsCategoryName, primary: unit.tag === cfg.units[0]?.tag };
}

// One config per alliance, main alliance first.
export function unitConfigs(cfg) {
  return cfg.units.length ? cfg.units.map(u => unitConfig(cfg, u)) : [{ ...cfg, primary: true }];
}
