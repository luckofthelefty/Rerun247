// What the app says about updates, and when it looks for one. The looking and the
// downloading are electron-updater's, wired up in main.js; these are the rules around it,
// kept apart so they can be tested.
//
// The one thing an update must never do is drop a live broadcast by itself. A new version
// is fetched in the background and then waits: it goes in when the person says so, or the
// next time they quit the app, which ends the stream anyway.

const FIRST_LOOK_MS = 60 * 1000;          // after the service is up
const LOOK_EVERY_MS = 6 * 60 * 60 * 1000;

// Where the updater stands: { phase, version, percent, error }.
//   idle, checking, current, downloading, ready, failed
const startState = () => ({ phase: 'idle', version: '', percent: 0, error: '' });

// RERUN247_UPDATE=off switches it off. RERUN247_UPDATE_URL points it at a folder of
// update files served over http (a stand-in for a check by hand); a run from source only
// looks when that is given.
function updatePlan(env, packaged) {
  if (String(env.RERUN247_UPDATE || '').toLowerCase() === 'off') return { on: false, url: '' };
  const url = /^https?:\/\//i.test(String(env.RERUN247_UPDATE_URL || '')) ? String(env.RERUN247_UPDATE_URL) : '';
  return { on: packaged || !!url, url };
}

// The line in the tray menu, and whether pressing it does something.
function menuItem(state, version) {
  switch (state.phase) {
    case 'checking': return { label: 'Looking for an update', enabled: false, does: '' };
    case 'downloading': return { label: `Getting version ${state.version}${state.percent ? ` (${Math.round(state.percent)}%)` : ''}`, enabled: false, does: '' };
    case 'ready': return { label: `Restart to update to ${state.version}`, enabled: true, does: 'install' };
    case 'current': return { label: `Up to date (${version}). Look again`, enabled: true, does: 'check' };
    case 'failed': return { label: 'Look for an update (the last try did not work)', enabled: true, does: 'check' };
    default: return { label: `Look for an update (this is ${version})`, enabled: true, does: 'check' };
  }
}

// What the person is asked once a new version is on disk.
function readyQuestion(version, streaming) {
  return {
    message: `Rerun 24/7 ${version} is ready.`,
    detail: streaming
      ? 'Updating restarts the app. The stream stops for about a minute and the video picks up where it was.\n\nLater installs the update the next time you quit Rerun 24/7, or when you choose "Restart to update" from the icon by the clock.'
      : 'Updating restarts the app. Later installs it the next time you quit Rerun 24/7.',
    buttons: [streaming ? 'Update now (the stream restarts)' : 'Update now', 'Later'],
  };
}

// The note by the clock when the window is not open to ask in.
const readyBalloon = (version) => ({
  title: `Rerun 24/7 ${version} is ready`,
  content: 'It installs the next time you quit. To update now, right-click this icon and choose "Restart to update".',
});

// A version is asked about once, not at every look.
const shouldAsk = (state, asked) => state.phase === 'ready' && !!state.version && state.version !== asked;

module.exports = { FIRST_LOOK_MS, LOOK_EVERY_MS, startState, updatePlan, menuItem, readyQuestion, readyBalloon, shouldAsk };
