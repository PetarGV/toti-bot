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
