// Starts everything: the saved state, the player, the library, Twitch, the loop and the page.
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import { createPlayer } from './player.js';
import { createYtdlp } from './ytdlp.js';
import { createLibrary } from './library.js';
import { createTwitch } from './twitch.js';
import { createEngine } from './engine.js';
import { createEnhance } from './enhance.js';
import { createEncoderPick } from './encoder-pick.js';
import { createGraphics } from './graphics.js';
import { createChat } from './chat.js';
import { createPublisher } from './publish.js';
import { createAlerts } from './alerts.js';
import { createMachine } from './machine.js';
import { createHttp } from './http.js';
import { findFfmpeg, findYtdlp } from './tools.js';
import { createAuth } from './auth.js';
import { createFolders } from './folders.js';
import { createYtdlpInstaller } from './ytdlp-install.js';
import { withoutKey } from './lib/ffargs.js';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.DATA_DIR || join(here, '..', 'data'));
const port = Number(process.env.PORT) || 8780;
const HOUR = 3600000;

const store = createStore(dataDir);

// The clock the schedule goes by. One chosen in Settings comes before the machine's own (in
// a container that is TZ in the compose file, or UTC with none).
// Taking TZ away again does not put the clock back, so the machine's zone is kept by name.
const ownZone = process.env.TZ || new Intl.DateTimeFormat().resolvedOptions().timeZone;
let zoneSet = false;
function applyZone() {
  const want = store.data.settings.timeZone;
  if (want) { if (process.env.TZ !== want) process.env.TZ = want; zoneSet = true; return; }
  if (!zoneSet) return;
  zoneSet = false;
  process.env.TZ = ownZone;
}
applyZone();
const logs = [];
function log(message) {
  const line = withoutKey(String(message), store.data.settings.streamKey);
  const at = new Date();
  logs.push({ at: at.getTime(), text: line });
  if (logs.length > 400) logs.splice(0, logs.length - 400);
  const two = (n) => String(n).padStart(2, '0');
  console.log(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}  ${line}`);
}

const ffmpeg = await findFfmpeg();
const player = createPlayer({ ffmpeg, log, getKey: () => store.data.settings.streamKey });
const ytdlp = createYtdlp({ bin: findYtdlp(dataDir), ffmpeg, getSettings: () => store.data.settings, log });
const library = createLibrary({ store, ytdlp, player, log });
const twitch = createTwitch({ dir: dataDir, getSettings: () => store.data.settings, log });
const graphics = createGraphics({ ffmpeg, dir: join(dataDir, 'gfx'), fontsDir: join(here, '..', 'assets', 'fonts'), log });
await graphics.start();
const enhance = createEnhance({ log, ffmpeg });
await enhance.ready;
const encoders = createEncoderPick({ ffmpeg, log });
const engine = createEngine({ store, player, library, twitch, graphics, enhance, encoders, log });
const chat = createChat({ store, engine, twitch, log });
const publisher = createPublisher({ store, engine, twitch, log });
const machine = createMachine({ player, dataDir });
const alerts = createAlerts({ store, engine, twitch, chat, publisher, machine, log });
const auth = createAuth({ dir: dataDir, envPassword: process.env.ADMIN_PASSWORD || '' });
const folders = createFolders();
const installer = createYtdlpInstaller({ dataDir, ytdlp, log, onNew: () => library.retryFailed() });
const server = createHttp({ store, engine, library, twitch, player, chat, publisher, alerts, machine, auth, folders, installer, onSettings: applyZone, logs, log, publicDir: join(here, '..', 'public') });

// HOST names the address the page listens on: 127.0.0.1 keeps it to this machine.
server.listen(port, process.env.HOST || undefined, () => {
  log(`control page on port ${port}${process.env.HOST ? ` of ${process.env.HOST}` : ''}, data in ${dataDir}`);
  if (process.send) process.send({ type: 'ready', port });
});
log(`yt-dlp ${(await ytdlp.version()) || 'is not installed: videos play from folders only. It can be added on the Sources tab'}`);
engine.start();
chat.start();
publisher.start();
machine.start();
alerts.start();

// Sources are read again every six hours, and yt-dlp is kept current once a day.
library.refreshAll(6 * HOUR);
setInterval(() => library.refreshAll(6 * HOUR), HOUR);
if (process.env.YTDLP_AUTO_UPDATE === '1') {
  const keep = () => installer.keepCurrent().catch((e) => log(`yt-dlp update: ${e.message}`));
  keep();
  setInterval(keep, 24 * HOUR);
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  log('stopping');
  server.close();
  // A word in chat first, and no more than three seconds spent on it. Not inside the Windows
  // app: there a stop is the person closing it, and "back in about a minute" would not be true.
  if (!process.send) {
    try { await Promise.race([chat.stopping(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* the stop goes on */ }
  }
  chat.stop();
  publisher.stop();
  alerts.stop();
  library.close(); // a download would carry on by itself after this process has gone
  await engine.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);

// Run by the desktop app, the service tells it what the stream is doing (for the tray icon
// and for keeping the PC awake) and stops when asked to. On Windows a kill ends a process
// at once, so nothing would be saved: the app asks, and waits.
if (process.send) {
  const tell = () => {
    const cur = engine.status.current;
    try { process.send({ type: 'status', state: engine.status.state, streaming: !!store.data.settings.streaming, title: cur ? cur.title : '' }); } catch { /* the app is gone */ }
  };
  setInterval(tell, 5000);
  process.on('message', (m) => { if (m && m.type === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
}
process.on('SIGINT', shutdown);
