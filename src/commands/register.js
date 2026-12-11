import { REST, Routes } from 'discord.js';
import { commandDefinitions } from './definitions.js';

// Register this instance's slash commands in its guild. Used by
// `npm run deploy-commands` and, with AUTO_DEPLOY_COMMANDS=true, on startup.
export async function registerGuildCommands(env = process.env) {
  const rest = new REST({ version: '10' }).setToken(env.DISCORD_TOKEN);
  await rest.put(
    Routes.applicationGuildCommands(env.CLIENT_ID, env.GUILD_ID),
    { body: commandDefinitions },
  );
  return commandDefinitions.length;
}

// Register through the logged-in client, so the application id always matches
// the token (no CLIENT_ID needed) and the guild is the one the bot is serving.
export async function registerCommandsOnReady(client, env = process.env) {
  const guildId = env.GUILD_ID;
  const guild = guildId ? await client.guilds.fetch(guildId).catch(() => null) : null;
  if (!guild) throw new Error(`Bot is not in guild ${guildId ?? '(GUILD_ID unset)'}`);
  const set = await guild.commands.set(commandDefinitions);
  const { logger } = await import('../utils/logger.js');
  logger.info(`Registered ${set.size} slash commands in ${guild.name}: ${[...set.values()].map(c => c.name).join(', ')}`);
  return set.size;
}
