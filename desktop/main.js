// Rerun 24/7 as a Windows app. The service is the same program that runs in Docker; this
// gives it a window, a tray icon, its own ffmpeg and a clean stop.
const { app, BrowserWindow, Tray, Menu, dialog, shell, powerSaveBlocker, nativeImage, ipcMain, nativeTheme } = require('electron');

const path = require('node:path');

// Where this copy keeps everything. It is named before the lock is taken because the lock
// goes by that folder: RERUN247_HOME gives a second, separate copy for trying things.
// A slash cannot be in a folder name, so the program and its folder are Rerun247 and what is
// shown is "Rerun 24/7".
app.setName('Rerun247');
const homeDir = process.env.RERUN247_HOME || process.env.ALWAYS_ON_HOME; // the second is the name it had before
if (homeDir) app.setPath('userData', path.resolve(homeDir));

// One copy only: a second one would start a second service on the same data folder. These
// lines stay above everything that does work, and exit (not quit) ends the second copy
// right here.
if (!app.requestSingleInstanceLock()) app.exit(0);

const fs = require('node:fs');
const { fork } = require('node:child_process');
const { readConfig, writeConfig, trayText } = require('./lib/config');
const { freePort } = require('./lib/free-port');
const { FFMPEG, haveFfmpeg, fetchFfmpeg } = require('./lib/ffmpeg-get');
const { noticePage } = require('./lib/pages');
const updates = require('./lib/updates');

const home = app.getPath('userData');
const dataDir = path.join(home, 'data');
const toolsDir = path.join(dataDir, 'tools');
const logDir = path.join(home, 'logs');
const configFile = path.join(home, 'desktop.json');
const serviceRoot = app.isPackaged ? path.join(process.resourcesPath, 'service') : path.join(__dirname, '..');
const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
const startHidden = process.argv.includes('--hidden');

let config = { lan: false, toldTray: false, width: 1320, height: 900 };
let win = null;
let tray = null;
let service = null;      // the child process while it runs
let port = 0;
let status = null;       // what the service last said the stream is doing
let awake = null;        // the id of the "keep the PC awake" hold while the stream is on
let quitting = false;
let restarts = 0;
let lastStart = 0;
let update = updates.startState();   // where the updater stands
let updater = null;                  // electron-updater, once it is set up
let askedVersion = '';               // the version the person was already asked about

const origin = () => `http://127.0.0.1:${port}`;
const saveConfig = (change) => { config = writeConfig(configFile, { ...config, ...change }); };

// ---------- the log ----------
let logStream = null;
function openLog() {
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, 'service.log');
  try { if (fs.statSync(file).size > 2e6) fs.renameSync(file, path.join(logDir, 'service.1.log')); } catch { /* no log yet */ }
  logStream = fs.createWriteStream(file, { flags: 'a' });
}
// The app's own lines, stamped the way the service stamps its lines (this PC's clock).
function note(text) {
  if (!logStream) return;
  const at = new Date();
  const two = (n) => String(n).padStart(2, '0');
  logStream.write(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}  app: ${text}\n`);
}

// ---------- the window ----------
function createWindow() {
  win = new BrowserWindow({
    width: config.width, height: config.height, minWidth: 420, minHeight: 500,
    show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1917' : '#f6f4ef', title: 'Rerun 24/7', icon, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenu(null);
  // The page stays the service's own. Anything else it links to (Twitch, GitHub) opens in
  // the PC's browser.
  const outside = (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${origin()}/`) && !url.startsWith('data:')) { e.preventDefault(); outside(url); } });
  // Closing the window leaves the stream running; Quit in the tray menu ends it.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    const [width, height] = win.getSize();
    saveConfig({ width, height });
    win.hide();
    if (!config.toldTray && tray) {
      tray.displayBalloon({ title: 'Rerun 24/7 is still running', content: 'Open it again, or quit, from this icon by the clock.', iconType: 'info' });
      saveConfig({ toldTray: true });
    }
  });
  win.on('closed', () => { win = null; });
}
function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
const showNotice = (title, text, opts) => { if (win) win.loadURL(noticePage(title, text, opts)); };

// ---------- the tray ----------
function drawTray() {
  if (!tray) return;
  tray.setToolTip(trayText(service ? status : null));
  const login = app.isPackaged ? app.getLoginItemSettings({ args: ['--hidden'] }) : null;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Rerun 24/7', click: showWindow },
    { type: 'separator' },
    ...(login ? [{ label: 'Start with Windows', type: 'checkbox', checked: login.openAtLogin, click: (item) => { app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] }); drawTray(); } }] : []),
    { label: 'Let other devices at home open the page', type: 'checkbox', checked: config.lan, click: (item) => setLan(item.checked) },
    { label: 'Open the folder with the log', click: () => shell.openPath(logDir) },
    ...(updater ? [updateMenuItem()] : []),
    { type: 'separator' },
    { label: status && status.streaming ? 'Quit (the stream stops)' : 'Quit', click: () => app.quit() },
  ]));
}

// The page on this PC only, or on the home network too. The service is started again to
// change it, and the video picks up where it was.
async function setLan(on) {
  if (on) {
    const { response } = await dialog.showMessageBox({
      type: 'question', buttons: ['Open it up', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Rerun 24/7',
      message: 'Let other devices at home open the page?',
      detail: `Phones and PCs on the same network can then open it at this PC's address, port ${port}. Windows may ask once whether to allow it. Set a password for the page first (Settings), or anyone on the network can run the stream.\n\nThe stream restarts for a moment and picks up where it was.`,
    });
    if (response !== 0) { drawTray(); return; }
  }
  saveConfig({ lan: on });
  await stopService();
  startService();
  drawTray();
}

// ---------- updates ----------
// A new version is fetched in the background and then waits for the person: an update
// never restarts a broadcast by itself (lib/updates.js has the rules and the wording).
function updateMenuItem() {
  const item = updates.menuItem(update, app.getVersion());
  return { label: item.label, enabled: item.enabled, click: () => { if (item.does === 'install') installUpdate(); else if (item.does === 'check') lookForUpdate(true); } };
}
function setUpdate(change) {
  update = { ...update, ...change };
  drawTray();
}
function setupUpdates() {
  const plan = updates.updatePlan(process.env, app.isPackaged);
  if (!plan.on) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (e) {
    note(`updates: not available (${e.message})`);
    updater = null;
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = false;   // quitting goes through before-quit below, which puts it in
  updater.allowDowngrade = false;
  updater.logger = { info: () => {}, debug: () => {}, warn: (m) => note(`updates: ${m}`), error: (m) => note(`updates: ${m}`) };
  if (plan.url) {
    updater.forceDevUpdateConfig = true;
    updater.setFeedURL({ provider: 'generic', url: plan.url });
  }
  updater.on('checking-for-update', () => { if (update.phase !== 'ready') setUpdate({ phase: 'checking', error: '' }); });
  updater.on('update-not-available', () => { if (update.phase !== 'ready') setUpdate({ phase: 'current' }); });
  updater.on('update-available', (info) => { note(`updates: version ${info.version} is out, getting it`); setUpdate({ phase: 'downloading', version: info.version, percent: 0 }); });
  updater.on('download-progress', (p) => { if (update.phase === 'downloading' && Math.round(p.percent) !== Math.round(update.percent)) setUpdate({ percent: p.percent }); });
  updater.on('error', (e) => { note(`updates: ${e && e.message ? e.message.split('\n')[0] : e}`); if (update.phase !== 'ready') setUpdate({ phase: 'failed', error: String(e && e.message) }); });
  updater.on('update-downloaded', (info) => {
    note(`updates: version ${info.version} is on disk and waits to be put in`);
    setUpdate({ phase: 'ready', version: info.version, percent: 100 });
    askAboutUpdate();
  });
  drawTray();
  setTimeout(() => lookForUpdate(false), updates.FIRST_LOOK_MS);
  setInterval(() => lookForUpdate(false), updates.LOOK_EVERY_MS);
}
async function lookForUpdate(byHand) {
  if (!updater || quitting || ['checking', 'downloading', 'ready'].includes(update.phase)) return;
  try {
    await updater.checkForUpdates();
  } catch (e) {
    // Said in the log by the error event. Only a look the person asked for is answered.
    if (byHand) dialog.showMessageBox({ type: 'info', buttons: ['OK'], title: 'Rerun 24/7', message: 'Could not look for an update.', detail: 'It needs the internet. The app carries on as it is and looks again later.' });
    return;
  }
  if (byHand && update.phase === 'current') dialog.showMessageBox({ type: 'info', buttons: ['OK'], title: 'Rerun 24/7', message: `This is the newest version (${app.getVersion()}).` });
}
// Asked once per version: in a box when the window is open, else as a note by the clock.
async function askAboutUpdate() {
  if (!updates.shouldAsk(update, askedVersion) || quitting) return;
  askedVersion = update.version;
  if (!win || win.isDestroyed() || !win.isVisible()) {
    if (tray) tray.displayBalloon({ ...updates.readyBalloon(update.version), iconType: 'info' });
    return;
  }
  const q = updates.readyQuestion(update.version, !!(status && status.streaming));
  const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: q.buttons, defaultId: 1, cancelId: 1, title: 'Rerun 24/7', message: q.message, detail: q.detail });
  if (response === 0) installUpdate();
}
// Ends the broadcast the clean way, then hands over to the installer, which starts the
// new version. If the installer cannot be started the app simply starts its service again.
async function installUpdate() {
  if (!updater || update.phase !== 'ready' || quitting) return;
  note(`updates: putting in version ${update.version}`);
  quitting = true;
  if (awake != null) { powerSaveBlocker.stop(awake); awake = null; }
  if (win && !win.isDestroyed() && win.isVisible()) showNotice('Updating', `Ending the broadcast, then installing version ${update.version}. The app reopens when it is done.`);
  await stopService();
  try {
    updater.quitAndInstall(true, true);
  } catch (e) {
    note(`updates: the installer could not be started (${e.message})`);
    quitting = false;
    showNotice('Starting', 'The update could not be put in. Starting again as it was.');
    startService();
  }
}

// ---------- ffmpeg ----------
async function getFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const have = haveFfmpeg(toolsDir);
  if (have) return have;
  for (;;) {
    showWindow();
    showNotice('Getting ffmpeg', 'Once, on the first start: the free program that makes the video. About 120 MB, from the people who build it.', { bar: true });
    try {
      const file = await fetchFfmpeg(toolsDir, (part) => {
        if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`window.setProgress && window.setProgress(${part}, ${JSON.stringify(`${Math.round(part * FFMPEG.bytes / 1e6)} of ${Math.round(FFMPEG.bytes / 1e6)} MB`)})`).catch(() => {});
      });
      note(`ffmpeg ${FFMPEG.version} fetched`);
      return file;
    } catch (e) {
      note(`ffmpeg could not be fetched: ${e.message}`);
      const { response } = await dialog.showMessageBox({
        type: 'warning', buttons: ['Try again', 'Quit'], defaultId: 0, cancelId: 1, title: 'Rerun 24/7',
        message: 'ffmpeg could not be fetched.', detail: `${e.message}\n\nAn internet connection is needed for this one download.`,
      });
      if (response !== 0) return '';
    }
  }
}

// ---------- the service ----------
let ffmpegPath = '';
function startService() {
  lastStart = Date.now();
  status = null;
  const child = fork(path.join(serviceRoot, 'src', 'index.js'), [], {
    cwd: serviceRoot,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: config.lan ? '0.0.0.0' : '127.0.0.1',
      FFMPEG_PATH: ffmpegPath,
      MEDIA_ROOT: 'off',                     // any folder on the PC can be a source, chosen in Windows' own dialog
      YTDLP_JS_RUNTIME: process.execPath,   // yt-dlp needs a JavaScript runtime for YouTube; the app is one
      YTDLP_AUTO_UPDATE: '1',
    },
  });
  service = child;
  child.stdout.on('data', (d) => logStream && logStream.write(d));
  child.stderr.on('data', (d) => logStream && logStream.write(d));
  child.on('message', (m) => {
    if (!m || child !== service) return;
    if (m.type === 'ready') {
      restarts = 0;
      if (win) win.loadURL(`${origin()}/`);
    }
    if (m.type === 'status') {
      status = m;
      // The PC is kept from sleeping while the stream is switched on, and only then.
      if (m.streaming && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
      if (!m.streaming && awake != null) { powerSaveBlocker.stop(awake); awake = null; }
      drawTray();
    }
  });
  child.on('exit', (code) => {
    if (child !== service) return;
    service = null;
    status = null;
    drawTray();
    if (quitting || stopping) return;
    // It stopped by itself. It is started again, a little later each time it keeps happening.
    note(`the service stopped by itself (code ${code}); starting it again`);
    if (Date.now() - lastStart > 600000) restarts = 0;
    restarts += 1;
    showNotice('Starting again', 'The service stopped and is being started again. The video picks up where it was.');
    setTimeout(() => { if (!quitting && !service) startService(); }, Math.min(30000, 2000 * restarts));
  });
  drawTray();
}

// Asks the service to stop and waits for it: it ends the broadcast, saves where the video
// was and says it stopped on purpose. Only after 25 seconds is it ended the hard way.
let stopping = false;
function stopService() {
  return new Promise((resolve) => {
    const child = service;
    if (!child) { resolve(); return; }
    stopping = true;
    const done = () => { clearTimeout(timer); stopping = false; if (service === child) service = null; resolve(); };
    const timer = setTimeout(() => { note('the service did not stop in time and was ended'); try { child.kill(); } catch { /* gone */ } }, 25000);
    child.once('exit', done);
    try { child.send({ type: 'shutdown' }); } catch { try { child.kill(); } catch { /* gone */ } }
  });
}

// ---------- what the page may ask ----------
const fromPage = (e) => !!port && String(e.senderFrame && e.senderFrame.url).startsWith(`${origin()}/`);
ipcMain.handle('choose-folder', async (e) => {
  if (!fromPage(e)) return '';
  const r = await dialog.showOpenDialog(win, { title: 'Choose a folder of videos', properties: ['openDirectory'] });
  return r.canceled || !r.filePaths.length ? '' : r.filePaths[0];
});
ipcMain.handle('choose-file', async (e, kind) => {
  if (!fromPage(e)) return '';
  const all = { name: 'All files', extensions: ['*'] };
  const r = await dialog.showOpenDialog(win, kind === 'picture'
    ? { title: 'Choose a picture or a video', properties: ['openFile'], filters: [{ name: 'Pictures and videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm', 'mkv', 'mov'] }, all] }
    : { title: 'Choose a file', properties: ['openFile'], filters: [all] });
  return r.canceled || !r.filePaths.length ? '' : r.filePaths[0];
});

// ---------- start and quit ----------
app.on('second-instance', showWindow);
app.on('window-all-closed', () => { /* it lives in the tray */ });

app.whenReady().then(async () => {
  fs.mkdirSync(dataDir, { recursive: true });
  openLog();
  config = readConfig(configFile);
  note(`Rerun 24/7 ${app.getVersion()} starting, data in ${dataDir}`);
  tray = new Tray(icon.resize({ width: 32, height: 32 }));
  tray.on('click', showWindow);
  drawTray();
  createWindow();
  showNotice('Starting', 'One moment.');
  if (!startHidden) showWindow();

  ffmpegPath = await getFfmpeg();
  if (!ffmpegPath) { quitting = true; app.exit(0); return; }
  try {
    port = await freePort(8780);
  } catch (e) {
    dialog.showErrorBox('Rerun 24/7', e.message);
    quitting = true;
    app.exit(1);
    return;
  }
  showNotice('Starting', 'One moment.');
  startService();
  setupUpdates();
});

app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  if (awake != null) { powerSaveBlocker.stop(awake); awake = null; }
  if (win && !win.isDestroyed() && win.isVisible()) showNotice('Stopping', 'Ending the broadcast and saving where the video was.');
  stopService().then(() => {
    note('stopped');
    // A version that was fetched and waiting goes in now, quietly, and is not started.
    if (updater && update.phase === 'ready') {
      try { note(`updates: putting in version ${update.version} on the way out`); updater.quitAndInstall(true, false); return; } catch (err) { note(`updates: the installer could not be started (${err.message})`); }
    }
    app.exit(0);
  });
});
