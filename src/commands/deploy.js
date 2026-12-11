// Run once: node src/commands/deploy.js
import 'dotenv/config';
import { registerGuildCommands } from './register.js';

console.log('Registering slash commands...');
const count = await registerGuildCommands();
console.log(`Done (${count} commands).`);
