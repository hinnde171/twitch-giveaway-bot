import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore } from './config.js';
import { formatAnnouncement, GiveawayEngine } from './giveaway-engine.js';
import { createHttpServer } from './http-server.js';
import { TwitchIrcClient } from './twitch-irc.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const configStore = new ConfigStore(CONFIG_PATH);
const initialConfig = configStore.load();

const engine = new GiveawayEngine(configStore);
if (initialConfig.autoStartCollecting) {
  engine.startCollecting();
}
const ircClient = new TwitchIrcClient();
const http = createHttpServer({
  configStore,
  engine,
  ircClient,
  publicDir: PUBLIC_DIR,
});

ircClient.on('message', (msg) => {
  engine.handleChatMessage(msg);
});

ircClient.on('status', () => {
  http.broadcastState();
});

engine.on('change', () => {
  http.broadcastState();
});

engine.on('winner_revealed', ({ winner, responseTimeoutSec }) => {
  const cfg = configStore.get();
  if (!cfg.announceInChat) {
    engine.setChatAnnouncementResult({
      sent: false,
      reason: 'Анонс в чат выключен в настройках',
    });
    return;
  }
  const text = formatAnnouncement(cfg.announceTemplate, winner, responseTimeoutSec);
  const res = ircClient.sendChatMessage(text);
  engine.setChatAnnouncementResult(res);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  ircClient.disconnect();
  engine.dispose();
  await http.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  const address = await http.start(initialConfig.port);
  const port = typeof address === 'object' && address ? address.port : initialConfig.port;

  if (initialConfig.channel) {
    ircClient.configure({
      channel: initialConfig.channel,
      botUsername: initialConfig.botUsername,
      oauthToken: initialConfig.oauthToken,
    });
  }

  console.log('');
  console.log('=======================================================');
  console.log('  Twitch Giveaway Bot запущен!');
  console.log(`  Панель управления / OBS Dock : http://127.0.0.1:${port}/`);
  console.log(`  Оверлей OBS (640x300)        : http://127.0.0.1:${port}/overlay`);
  console.log(`  Галерея дизайнов             : http://127.0.0.1:${port}/themes`);
  console.log('=======================================================');
  console.log('');
} catch (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `[Ошибка] Порт ${initialConfig.port} уже занят — возможно, бот уже запущен.`,
    );
    ircClient.disconnect();
    engine.dispose();
    process.exit(0);
  }
  console.error('[Ошибка запуска]', err);
  process.exit(1);
}
