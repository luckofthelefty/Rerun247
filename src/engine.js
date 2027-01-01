// The loop that keeps the channel on air: pick what plays, make sure it is on disk, set the
// title, play it, and end and restart the broadcast before Twitch's 48 hours are up.
import { peekNext, commit, upcoming, cutDue, settleBag, tidySchedule, stillOn, forecast, guide, rotationIds } from './lib/planner.js';
import { moveUpNext } from './lib/up-next.js';
import { downloadText } from './lib/download-text.js';
import { streamTarget, isRtmp, isPreview, isVideoFile, standbyResume, toolMissing } from './lib/ffargs.js';
import { streamTitle, videoDate, videoTitle } from './lib/titles.js';
import { sessionAgeMs, restartBefore, restartNow, plannedRestart, limitMs, nextGapSec } from './lib/session.js';
import { needsRestart } from './lib/settings.js';
import { restartForecast } from './lib/restart-notes.js';
import { tagView, tagPlace, tagColors } from './lib/graphics.js';
import { showKind } from './lib/shows.js';
import { twitchIngest, planSummary, trackName } from './lib/enhanced.js';
import { AUTO, SOFTWARE, encoderName } from './lib/encoder-pick.js';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const MIN = 60000;
const HOUR = 3600000;

// enhance: asks Twitch what to send for Enhanced Broadcasting (enhance.js); null where there is none.
// What ffmpeg says when an encoder will not start, as against a file that will not play.
const ENCODER_REFUSED = /open(?:ing)? encoder|initializing output stream|Device creation failed|No VA display|Error creating a (QSV|MFX) session|Cannot load .*(nvenc|cuda)|amfrt\d*\.dll|No capable devices found|OpenEncodeSessionEx failed|InitializeEncoder failed|required nvenc API version|minimum required Nvidia driver/i;

export function createEngine({ store, player, library, twitch, graphics = null, enhance = null, encoders = null, log }) {
  const { data } = store;
  const status = {
    state: 'off',          // off | needs-key | live | standby | restarting
    note: '',
    current: null,         // { videoId, title, date, from, position, duration, startedAt }
    pushStartedAt: 0,
    twitchStartedAt: 0,
    twitch: null,          // what Twitch last said about the channel
    twitchAt: 0,           // when it last answered
    notLiveSince: 0,       // since when it has said "not live" while the service was sending
    streamTitle: '',
    lastRestartAt: 0,
    encoder: null,         // with the Encoder on Automatic: { auto, name, label }, the one in use
    paused: null,          // { until, by } while a moderator has the video on hold
    enhanced: null,        // Enhanced Broadcasting for the broadcast that is on: its qualities, or why it is not used; null while it is switched off
  };
  let closing = false;
  let notBefore = 0;       // the pusher is not started again before this
  let backoff = 5000;
  let learnedGap = 0;      // a longer break, once Twitch has shown the set one is too short
  const gapSec = () => Math.max(data.settings.restartGapSec, learnedGap);
  let pushSettings = null; // the settings the running pusher was started with
  let verify = null;       // { before } the start time Twitch gave before the last restart
  let wake = null;
  let cycling = false;     // the broadcast is being ended on purpose
  let expectedDown = false; // the pusher going away is our doing, not a dropped connection
  let downKind = '';        // while restarting: 'restart' when it is on purpose, 'drop' when the connection went

  // Enhanced Broadcasting. The plan is what Twitch asked this PC to send for the broadcast
  // that is on: several qualities, and where to. Anything that goes wrong with it ends in the
  // one quality the stream had without it, never in no stream.
  let plan = null;
  let planWorked = false;   // something has played in those qualities, so the encoder can make them
  let enhancedOff = '';     // why it is left alone until the broadcast is next restarted on purpose
  // The Encoder setting's Automatic: which encoder this machine's trials came out at. Asked
  // again from scratch after a restart on purpose; a pick already made costs nothing.
  let autoEncoder = '';
  let freshPick = false;
  const encoderNow = (s = data.settings) => (s.encoder === AUTO ? autoEncoder || SOFTWARE : s.encoder);
  // The log names the encoder whichever way it was chosen. Automatic writes its own line when
  // it has tried the cards; one picked in Settings used to leave no line at all, so the log
  // went on showing the earlier "Automatic uses" line.
  let saidPick = '';
  async function pickEncoder(s) {
    if (s.encoder !== AUTO) {
      status.encoder = null;
      if (saidPick !== s.encoder) { saidPick = s.encoder; log(`encoder: ${encoderName(s.encoder)}, picked in Settings`); }
      return;
    }
    saidPick = '';
    const fresh = freshPick && !player.pusher;
    if (fresh) freshPick = false;
    try {
      autoEncoder = encoders ? await encoders.pick(s, { fresh }) : SOFTWARE;
    } catch (e) {
      autoEncoder = SOFTWARE;
      log(`encoder: the graphics cards could not be tried (${e.message}); using ${encoderName(SOFTWARE)}`);
    }
    status.encoder = { auto: true, name: autoEncoder, label: encoderName(autoEncoder) };
  }
  // With Automatic, an encoder that passed its trial and then would not start for a video
  // or the standby picture: it is left alone and the broadcast starts over with the next in
  // line. True when there was another to go to.
  async function nextEncoder(error) {
    const s = data.settings;
    if (s.encoder !== AUTO || !encoders || encoderNow(s) === SOFTWARE || toolMissing(error) || !ENCODER_REFUSED.test(error || '')) return false;
    encoders.setAside(encoderNow(s));
    expectedDown = true;
    await player.stopPusher();
    status.pushStartedAt = 0;
    status.twitchStartedAt = 0;
    notBefore = Date.now() + 2000;
    return true;
  }
  // The settings a video or the standby picture is made with.
  const playSettings = () => ({ ...data.settings, encoder: encoderNow(), ...(plan ? { tracks: plan.tracks, audioBitrateK: plan.audioBitrateK } : {}) });
  // Never throws: why there is no plan is kept for the page and the log.
  async function enhancedPlan(s, target) {
    status.enhanced = null;
    if (!s.enhanced) return null;
    const no = (why) => {
      status.enhanced = { on: false, why };
      log(`Enhanced Broadcasting is not used for this broadcast: ${why}`);
      return null;
    };
    if (!enhance || !enhance.available) return no((enhance && enhance.why) || 'it is only in the Windows app');
    if (!twitchIngest(target)) return no('the stream is not going to Twitch');
    if (enhancedOff) return no(enhancedOff);
    try {
      const p = await enhance.plan(s);
      if (p.tracks.length < 2) return no('Twitch asked this PC for one quality only');
      status.enhanced = planSummary(p);
      log(`Enhanced Broadcasting: Twitch asked for ${p.tracks.map(trackName).join(', ')}${p.note ? ` and said: ${p.note}` : ''}`);
      return p;
    } catch (e) {
      return no(e.message || 'Twitch could not be asked');
    }
  }
  // The qualities could not be made or sent: the broadcast is started over with one.
  async function dropEnhanced(why, detail = '') {
    enhancedOff = why;
    log(`Enhanced Broadcasting: ${why}${detail ? ` (${detail})` : ''}. Carrying on with one quality`);
    expectedDown = true;
    await player.stopPusher();
    status.pushStartedAt = 0;
    status.twitchStartedAt = 0;
    notBefore = Date.now() + 2000;
  }

  const ctx = (nowMs = Date.now()) => ({
    videos: data.videos, sources: data.sources, nowMs,
    graceMs: data.settings.scheduleGraceMin * MIN,
    minSec: data.settings.minMinutes * 60,
    order: data.settings.order,
    whole: !!data.settings.randomWhole,
  });
  // With whole random streams the plan is told the stream is on, so that it can tell a
  // showing waiting behind a long stream from one missed while the stream was off.
  const on = () => { if (data.settings.randomWhole) stillOn(data.plan, Date.now(), data.settings.scheduleGraceMin * MIN); };

  const age = () => sessionAgeMs(Date.now(), status);
  const hoursText = (ms) => { const m = Math.round(ms / MIN); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

  function pause(ms) {
    return new Promise((ok) => {
      const t = setTimeout(() => { wake = null; ok(); }, ms);
      wake = () => { clearTimeout(t); wake = null; ok(); };
    });
  }
  const nudge = () => { if (wake) wake(); };

  // The rotation's order is decided once and kept, whether or not the stream is on.
  function settle() {
    const c = ctx();
    const tidied = tidySchedule(data.plan, c.nowMs, c.graceMs ?? 2 * 3600000, c.whole && Number.isFinite(data.plan.floor) ? data.plan.floor : Infinity);
    if (settleBag(data.plan, c) || tidied) store.save();
  }

  // The videos to have on disk, in the order they will be needed.
  function wanted() {
    settle();
    const ids = [];
    if (data.resume) ids.push(data.resume.videoId);
    if (status.current && status.current.videoId) ids.push(status.current.videoId);
    for (const p of upcoming(data.plan, ctx(), data.settings.prefetch, Date.now(), status.current)) ids.push(p.videoId);
    // The video a scheduled one cut off is kept on disk: it carries on afterwards.
    if (data.plan.held) ids.push(data.plan.held.videoId);
    return [...new Set(ids)];
  }

  // Ends the broadcast and leaves a gap before the next one, so Twitch starts a new 48 hours.
  async function cycle(why) {
    if (cycling) return;
    cycling = true;
    expectedDown = true;
    downKind = 'restart';
    log(`restarting the broadcast: ${why}`);
    enhancedOff = ''; // a restart on purpose tries Enhanced Broadcasting again
    freshPick = true; // and with the encoder on Automatic, the graphics cards
    status.state = 'restarting';
    status.note = `Restarting the broadcast: ${why}.`;
    verify = { before: status.twitchStartedAt };
    await player.stopPusher();
    status.pushStartedAt = 0;
    status.twitchStartedAt = 0;
    status.lastRestartAt = Date.now();
    notBefore = Date.now() + gapSec() * 1000;
    status.note = `Restarting the broadcast: ${why}. Back on air in ${gapSec()} seconds.`;
    cycling = false;
    nudge();
  }

  let titleOnTwitch = '';   // the title Twitch last took
  let titleTries = { title: '', n: 0 };
  async function announce(video) {
    const s = data.settings;
    const title = streamTitle(s.titleTemplate, video, s.dateStyle);
    status.streamTitle = title;
    // Only a broadcast that goes to Twitch changes the channel's title, and only the
    // channel's own sign-in can.
    if (!twitch.canTitle || !player.pusher || !isRtmp(player.pusher.target)) return;
    titleTries = { title, n: titleTries.title === title ? titleTries.n + 1 : 1 };
    try {
      await twitch.setChannel({ title, category: s.category });
      titleOnTwitch = title;
      log(`title: ${title}`);
    } catch (e) {
      log(`Twitch would not take the title: ${e.message}`);
    }
  }

  // Whether the thing that would play next can play this moment.
  function somethingReady() {
    if (data.resume && data.videos[data.resume.videoId]) return library.isReady(data.videos[data.resume.videoId]);
    const pick = peekNext(data.plan, ctx());
    return !!(pick && data.videos[pick.videoId] && library.isReady(data.videos[pick.videoId]));
  }

  // The standby file, looked at once: a video is played on a loop, and each stretch of
  // standby carries on where the one before it stopped.
  let standbyFile = { path: '', video: null };
  let standbyPos = 0;
  async function standbyVideo(path) {
    if (standbyFile.path !== path) {
      const p = await player.probe(path);
      const ok = p.hasVideo && p.duration > 0;
      if (!ok) log(`standby: "${path}" cannot be played as a video, showing a dark screen`);
      standbyFile = { path, video: ok ? { duration: p.duration, hasAudio: p.hasAudio } : null };
      standbyPos = 0;
    }
    return standbyFile.video;
  }

  // The encoder would not start for the standby picture: what the page says about it, until
  // something plays. The log line is not written again every five seconds.
  let refused = '';
  let standbySaid = { text: '', at: 0 };
  // hold: the standby of a pause, which ends when the pause does and not when a video is ready.
  async function standby(note, hold = false) {
    status.state = 'standby';
    status.note = refused ? `${refused} ${note}` : note;
    status.current = null;
    let image = data.settings.standbyImage;
    let video = null;
    if (isVideoFile(image)) {
      video = await standbyVideo(image);
      if (!video) image = '';
    }
    // A video goes out in longer stretches, so it is seldom restarted; either way the stretch
    // is cut short the moment something can play.
    const over = () => (hold ? !status.paused || Date.now() >= status.paused.until : somethingReady());
    const watch = setInterval(() => { try { if (over()) player.stop('ready'); } catch { /* looked at again in two seconds */ } }, 2000);
    const seconds = video ? 120 : 15;
    const r = await player.playStandby(playSettings(), { seconds, image, video, startSec: standbyPos });
    clearInterval(watch);
    if (plan && r.reason === 'ended') planWorked = true;
    if (plan && !planWorked && r.reason === 'failed' && !toolMissing(r.error)) return dropEnhanced(`the encoder would not make ${plan.tracks.length} qualities at once`, r.error);
    if (video) standbyPos = standbyResume(video, standbyPos, (r.position || standbyPos) - standbyPos, seconds);
    if (r.reason === 'failed') {
      if (r.error !== standbySaid.text || Date.now() - standbySaid.at > 5 * MIN) {
        standbySaid = { text: r.error, at: Date.now() };
        log(`standby failed: ${r.error}`);
      }
      if (await nextEncoder(r.error)) return;
      // The encoder picked in Settings will not start, so nothing at all is going out.
      if (!toolMissing(r.error) && ENCODER_REFUSED.test(r.error || '')) {
        refused = `${encoderName(encoderNow())} would not start, so nothing is going out. Pick another Encoder in Settings, or Automatic.`;
        status.note = `${refused} ${note}`;
      }
      await sleep(5000);
    } else if (r.reason === 'ended') {
      refused = '';
      standbySaid = { text: '', at: 0 };
    }
  }

  async function playVideo(video, from, startSec) {
    status.state = 'live';
    status.note = '';
    refused = '';
    standbySaid = { text: '', at: 0 };
    status.current = { videoId: video.id, title: videoTitle(video), date: videoDate(video), from, position: startSec, duration: video.duration || 0, startedAt: Date.now() };
    // The tag for this video is drawn before the video starts, so its first frames carry it
    // (and not what the last video left up). Never waited for long.
    followingAt = 0;
    try { await Promise.race([drawTag(), sleep(700)]); } catch (err) { log(`graphics: ${err.message}`); }
    data.resume = { videoId: video.id, position: startSec, from };
    store.save();
    announce(video);
    log(`playing: ${video.title}${startSec ? ` (from ${Math.round(startSec / 60)} min)` : ''}`);
    let saved = Date.now();
    const what = library.playing(video);
    const overlay = tagOverlay();
    status.current.own = !!what.own;   // the picture is her own recording, whose times may differ from the upload's
    status.current.tag = !!overlay;    // this video carries the corner tag
    const result = await player.playFile(playSettings(), what.file, {
      startSec,
      hasAudio: what.hasAudio,
      pieces: what.pieces,
      overlay,
      // The fade out needs the true length of the file that plays: a download and her own
      // recording were measured, a file that only stands in for the upload was not.
      fadeSec: data.settings.fadeSec,
      duration: !video.copy || video.copy.own ? video.duration || 0 : 0,
      onProgress: (pos) => {
        status.current.position = pos;
        if (Date.now() - saved > 30000) { saved = Date.now(); data.resume.position = pos; on(); store.save(); }
      },
    });
    const played = result.position - startSec;
    if (plan && played >= 5) planWorked = true;
    // What a command asked for when it stopped the video: a place to go to, or the video before.
    const seekTo = pendingSeek;
    const prevId = pendingPrev;
    pendingSeek = null;
    pendingPrev = null;
    const done = () => {
      video.lastPlayed = Date.now();
      video.plays = (video.plays || 0) + 1;
      // The parts that were inside her own recording have been shown with it.
      if (what.own) for (const id of (video.copy && video.copy.covers) || []) if (data.videos[id]) data.videos[id].lastPlayed = Date.now();
      data.history.unshift({ videoId: video.id, title: videoTitle(video), date: videoDate(video), at: Date.now(), how: result.reason });
      data.history = data.history.slice(0, 100);
      data.resume = null;
    };
    switch (result.reason) {
      case 'ended':
      case 'skip':
        done();
        break;
      case 'cut':
        // A scheduled video cut in. What was playing from the rotation or the queue carries
        // on after it, unless it was nearly over anyway.
        if (from !== 'schedule' && video.duration && video.duration - result.position > 300) {
          data.plan.held = { videoId: video.id, position: Math.max(0, result.position - 3) };
          data.resume = null;
        } else {
          done();
        }
        break;
      case 'failed': {
        // With several qualities to make and nothing made yet, it is taken as the encoder
        // refusing that many at once, not as the video's fault: the video starts again in one.
        if (plan && !planWorked && played < 1 && !toolMissing(result.error)) {
          await dropEnhanced(`the encoder would not make ${plan.tracks.length} qualities at once`, result.error);
          data.resume = { videoId: video.id, position: startSec, from };
          status.current = null;
          store.save();
          return result;
        }
        log(`"${video.title}" stopped: ${result.error || 'ffmpeg gave up'}`);
        // ffmpeg or an encoder that will not start is not the video's fault: nothing is set
        // aside or counted as played, or one bad setting would mark the whole library as
        // unplayable. It is tried again shortly.
        const noTool = toolMissing(result.error);
        const nearEnd = video.duration && result.position > video.duration - 30;
        if (nearEnd && !noTool) { done(); break; }
        if (!noTool && played < 1 && await nextEncoder(result.error)) {
          data.resume = { videoId: video.id, position: startSec, from };
          status.current = null;
          store.save();
          return result;
        }
        if (noTool || (played < 1 && ENCODER_REFUSED.test(result.error || ''))) {
          data.resume = null;
          status.state = 'standby';
          status.note = noTool ? 'ffmpeg could not be started, so nothing can play. Starting Rerun 24/7 again may put it back.' : 'The encoder would not start. Try another Encoder in Settings.';
          status.current = null;
          store.save();
          await pause(30000);
          return result;
        }
        // A bad spot in a file: carry on a little past it once; a file that will not play at all is set aside.
        if (played > 60) data.resume = { videoId: video.id, position: result.position + 5, from };
        else { library.fail(video, result.error || 'would not play'); data.resume = null; }
        break;
      }
      case 'previous': {
        // The video before this one plays again from its start, and this one carries on after
        // it from where it was (or starts over later, if another video is already waiting to).
        if (video.duration && video.duration - result.position > 60) {
          if (!data.plan.held) data.plan.held = { videoId: video.id, position: Math.max(0, result.position - 3) };
          else data.plan.queue = [video.id, ...data.plan.queue.filter((id) => id !== video.id)];
        }
        data.resume = prevId && data.videos[prevId] ? { videoId: prevId, position: 0, from: 'queue' } : null;
        break;
      }
      default: // a pause, a jump, or the broadcast went down or was restarted: pick the video up where it was, or where it was sent
        data.resume = { videoId: video.id, position: seekTo != null ? seekTo : Math.max(0, result.position - 3), from };
    }
    status.current = null;
    store.save();
    return result;
  }

  async function step() {
    if (cycling) return pause(500);
    const s = data.settings;
    await pickEncoder(s);
    if (data.settings !== s || closing) return undefined; // the settings were saved meanwhile
    const target = streamTarget(s.ingest, s.streamKey);
    if (!s.streaming || !target) {
      expectedDown = true;
      if (player.pusher) { await player.stopPusher(); log('the stream is off'); }
      status.state = s.streaming ? 'needs-key' : 'off';
      status.note = s.streaming ? 'Add the stream key in Settings.' : '';
      status.pushStartedAt = 0;
      status.twitchStartedAt = 0;
      status.current = null;
      status.paused = null;
      status.enhanced = null;
      plan = null;
      return pause(3000);
    }
    if (!player.pusher) {
      if (Date.now() < notBefore) return pause(Math.min(1000, notBefore - Date.now()));
      plan = await enhancedPlan({ ...s, encoder: encoderNow(s) }, target);
      if (data.settings !== s || player.pusher || closing) return undefined; // the settings were saved while Twitch was asked
      const sending = player.startPusher(plan ? plan.target : target, plan ? { tracks: plan.tracks.length, hide: [plan.key] } : {});
      planWorked = false;
      if (plan) {
        // Sent in several qualities and gone within moments, with nobody here having stopped
        // it: Twitch or this ffmpeg would not have it that way.
        const mine = plan;
        sending.exited.then(() => {
          if (plan === mine && !expectedDown && !closing && Date.now() - sending.startedAt < 20000) {
            enhancedOff = 'the stream was not taken in several qualities';
            log(`Enhanced Broadcasting: ${enhancedOff}. Carrying on with one quality`);
          }
        });
      }
      expectedDown = false;
      pushSettings = { ...s };
      status.pushStartedAt = Date.now();
      status.twitchStartedAt = 0;
      log(isRtmp(target) ? 'going live' : isPreview(target) ? 'playing for the preview only, nothing is sent to Twitch' : `writing the stream to ${target}`);
    }

    // On hold: the standby picture, until a moderator says play or the pause runs out.
    if (status.paused) {
      if (Date.now() < status.paused.until) {
        const at = new Date(status.paused.until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        return standby(`Paused${status.paused.by ? ` by ${status.paused.by}` : ''}. Carries on by itself at ${at}.`, true);
      }
      log('the pause ran out; carrying on');
      status.paused = null;
    }

    // What plays: the video that was interrupted, else the next pick.
    on();
    let video = null;
    let pick = null;
    let startSec = 0;
    let from = 'rotation';
    if (data.resume && data.videos[data.resume.videoId]) {
      video = data.videos[data.resume.videoId];
      startSec = data.resume.position || 0;
      from = data.resume.from || 'rotation';
      if (video.duration && startSec > video.duration - 20) { data.resume = null; return undefined; }
    } else {
      data.resume = null;
      pick = peekNext(data.plan, ctx());
      if (!pick) return standby(Object.keys(data.videos).length ? 'Nothing is ready to play.' : 'Add a source to have something to play.');
      video = data.videos[pick.videoId];
      from = pick.from;
      startSec = pick.startSec || 0;
    }
    if (!library.isReady(video)) {
      if (video.local) { library.fail(video, 'the file is not there'); return undefined; }
      const d = library.downloads.get(video.id);
      if (library.paused) return standby(`Downloads are paused, so "${videoTitle(video)}" is not being fetched. Let them carry on, on this page under Broadcast.`);
      return standby(`Getting "${videoTitle(video)}"${d ? ` (${downloadText(d)})` : ''}`);
    }

    const left = Math.max(0, (video.duration || 0) - startSec) * 1000;
    if (restartBefore({ ageMs: age(), itemMs: left, limitMs: limitMs(s.sessionHours) })) {
      return cycle('the next video would run past the 48 hour limit');
    }
    if (plannedRestart({ ageMs: age(), everyMs: s.restartEveryHours * HOUR, waitMs: s.restartWaitHours * HOUR, itemMs: left, between: true })) {
      return cycle(`it has been on for ${hoursText(age())}, and no video is on`);
    }
    if (pick) { commit(data.plan, pick); store.save(); }

    const pushedAt = Date.now();
    const result = await playVideo(video, from, startSec);
    if (result.reason === 'pusher' && !expectedDown && !closing) {
      // Twitch closed the connection, or the network dropped. Wait a little longer each time.
      if (Date.now() - pushedAt > 5 * MIN) backoff = 5000;
      const atOnce = Date.now() - status.pushStartedAt < 20000;
      status.state = 'restarting';
      downKind = 'drop';
      status.note = atOnce ? 'Twitch did not take the stream. Check the stream key and the server address.' : 'The connection to Twitch dropped. Reconnecting.';
      log(`the stream went down; trying again in ${Math.round(backoff / 1000)} s`);
      notBefore = Date.now() + backoff;
      backoff = Math.min(60000, backoff * 2);
    }
    return undefined;
  }

  async function run() {
    while (!closing) {
      try {
        await step();
      } catch (e) {
        log(`engine: ${e.stack || e.message}`);
        await sleep(5000);
      }
    }
  }

  // Things that cannot wait for a video to end, looked at every five seconds.
  async function watch() {
    const s = data.settings;
    if (!player.pusher) return;
    if (cycling) return;
    if (!s.streaming) { expectedDown = true; return void player.stopPusher(); }
    if (pushSettings && needsRestart(pushSettings, s)) {
      log('stream settings changed; restarting the broadcast to use them');
      pushSettings = null;
      return void cycle('settings changed');
    }
    if (!status.current) return;
    if (restartNow({ ageMs: age(), limitMs: limitMs(s.sessionHours) })) {
      return void cycle('the broadcast is close to the 48 hour limit');
    }
    // The restart every few hours: a video that is over soon is let finish, a longer one is
    // interrupted and carries on afterwards.
    const cur = status.current;
    const leftMs = cur.duration ? Math.max(0, cur.duration - cur.position) * 1000 : null;
    if (plannedRestart({ ageMs: age(), everyMs: s.restartEveryHours * HOUR, waitMs: s.restartWaitHours * HOUR, itemMs: leftMs })) {
      return void cycle(`it has been on for ${hoursText(age())}, and the video still has ${leftMs ? hoursText(leftMs) : 'an unknown time'} to go`);
    }
    // A scheduled video cuts in only once it is on disk; until then what is on stays on.
    const due = cutDue(data.plan, ctx(), status.current.videoId, status.current.from);
    if (due && library.isReady(data.videos[due.videoId])) {
      log('a scheduled video is due; cutting to it');
      player.stop('cut');
    }
  }

  // The corner tag. A video is given the tag's picture to lay over itself when it starts;
  // what the picture shows is then decided here, once a second.
  function tagOverlay() {
    if (!graphics || !graphics.ready || data.settings.graphics !== 'corner') return null;
    return { file: graphics.file, ...tagPlace(data.settings.width, data.settings.height) };
  }
  // A showing of a series is announced by the series' name, anything else by its own title.
  function nextTitle(pick) {
    const entry = pick.entryId && data.plan.schedule.find((e) => e.id === pick.entryId);
    const src = entry && entry.source && data.sources.find((x) => x.id === entry.source);
    if (src && !src.channel && showKind(src.name).kind === 'series') return src.name;
    return data.videos[pick.videoId] ? videoTitle(data.videos[pick.videoId]) : '';
  }
  let following = null;
  let followingAt = 0;
  let forced = null;       // { kind: 'now' | 'next', until } a banner asked for in chat
  let pendingSeek = null;  // where a command sent the video that is on
  let pendingPrev = null;  // the video a command asked to play again
  function whatFollows(now = Date.now()) {
    const pick = upcoming(data.plan, ctx(), 1, now, status.current)[0];
    return pick ? { title: nextTitle(pick), startsAt: pick.startsAt } : null;
  }
  function drawTag() {
    if (!graphics) return undefined;
    const s = data.settings;
    const cur = status.current;
    if (s.graphics !== 'corner' || !cur || status.state !== 'live') return graphics.show(null);
    const now = Date.now();
    if (now - followingAt > 5000) {
      followingAt = now;
      following = whatFollows(now);
    }
    if (forced && now >= forced.until) forced = null;
    const view = tagView({
      now: { title: cur.title, date: cur.date, startedAt: cur.startedAt }, next: following, nowMs: now,
      showSec: s.graphicsNowSec, everySec: s.graphicsEveryMin * 60, leadSec: s.graphicsNextMin * 60,
      force: forced ? forced.kind : '', hidden: !!data.tagHidden,
    });
    return graphics.show(view && { ...view, colors: tagColors({ panel: s.tagColor, accent: s.tagAccent }) });
  }

  // What Twitch says about the channel, every two minutes. Its start time is what the
  // 48 hours are counted from; after a restart it also shows whether the restart took.
  async function askTwitch() {
    // A title Twitch has not taken yet (the channel signed in after the video began, or
    // Twitch refused it) is given again, five times at most.
    const cur = status.current && data.videos[status.current.videoId];
    if (cur && status.streamTitle && titleOnTwitch !== status.streamTitle && twitch.canTitle && !(titleTries.title === status.streamTitle && titleTries.n >= 5)) await announce(cur);
    if (!twitch.connected) { status.twitch = null; status.notLiveSince = 0; return; }
    try {
      const t = await twitch.stream();
      status.twitch = t;
      status.twitchAt = Date.now();
      if (!player.pusher || !isRtmp(player.pusher.target)) { status.notLiveSince = 0; return; }
      const settled = Date.now() - status.pushStartedAt > 5 * MIN; // Twitch's answer can lag a few minutes
      if (t.live || !settled) status.notLiveSince = 0;
      else if (!status.notLiveSince) status.notLiveSince = Date.now();
      if (t.live && settled) {
        if (verify) {
          const next = nextGapSec({ gapSec: gapSec(), before: verify.before, after: t.startedAt });
          if (next !== gapSec()) log(`Twitch kept the same broadcast across the restart; the next break will be ${next} s`);
          learnedGap = next;
          verify = null;
        }
        status.twitchStartedAt = t.startedAt;
      }
    } catch (e) {
      log(`Twitch: ${e.message}`);
    }
  }

  const timers = [];
  function start() {
    run();
    timers.push(setInterval(() => watch().catch((e) => log(`watch: ${e.message}`)), 5000));
    timers.push(setInterval(() => library.work(wanted(), data.settings).catch((e) => log(`cache: ${e.message}`)), 8000));
    timers.push(setInterval(askTwitch, 2 * MIN));
    timers.push(setInterval(() => { try { drawTag(); } catch (e) { log(`graphics: ${e.message}`); } }, 1000));
    setTimeout(askTwitch, 15000);
  }

  // The week ahead, for the pages and the chat: with whole random streams how it will really
  // run from what is on now, else the schedule's own times. Worked out again when the plan
  // or what is on changes, and every half minute.
  let weekMemo = { key: '', at: 0, rows: [] };
  function week() {
    settle();
    const now = Date.now();
    const p = data.plan;
    const cur = status.current;
    const key = JSON.stringify([!!data.settings.randomWhole, p.schedule, p.queue, p.rest, p.marks, p.held, p.floor, (p.bag || []).slice(0, 40), cur && cur.videoId, Object.keys(data.videos).length]);
    if (key === weekMemo.key && now - weekMemo.at < 30000) return weekMemo.rows;
    const c = ctx(now);
    const rows = c.whole ? forecast(p, c, now, now + 7 * 86400000, cur) : guide(p, c, now, now + 7 * 86400000);
    weekMemo = { key, at: now, rows };
    return rows;
  }

  async function close() {
    closing = true;
    timers.forEach(clearInterval);
    nudge();
    await player.stopPusher();
    store.saveNow();
  }

  return {
    start, close, status, nudge, wanted, week,
    age,
    gapSec,
    upcoming: (n) => settle() || upcoming(data.plan, ctx(), n, Date.now(), status.current),
    skip: () => { if (!status.current) return false; log('skipped'); player.stop('skip'); return true; },
    // ---- what the chat bot and the page's buttons can do ----
    // What is on, with what a link to it needs; null while nothing plays.
    nowInfo: () => {
      const cur = status.current;
      if (!cur || status.state !== 'live') return null;
      const v = data.videos[cur.videoId] || {};
      return { ...cur, key: String(v.id || '').startsWith('yt:') ? v.key || '' : '' };
    },
    nextInfo: () => { settle(); return whatFollows(); },
    // Puts a banner up for a while. False when this video has no tag to show it on.
    flash: (kind, seconds) => {
      const cur = status.current;
      if (!graphics || !cur || !cur.tag || status.state !== 'live' || data.tagHidden) return false;
      followingAt = 0;
      forced = { kind, until: Date.now() + seconds * 1000 };
      drawTag();
      return true;
    },
    get tagHidden() { return !!data.tagHidden; },
    setTagHidden: (hidden) => { data.tagHidden = !!hidden; store.save(); forced = null; drawTag(); },
    // Holds the video where it is and shows the standby picture; it carries on by itself
    // after a while, so a forgotten pause never lasts the night.
    pauseAir: (by = '') => {
      if (!status.current || status.state !== 'live') return false;
      status.paused = { until: Date.now() + data.settings.chat.pauseMaxMin * MIN, by };
      log(`paused${by ? ` by ${by}` : ''}`);
      player.stop('pause');
      return true;
    },
    resumeAir: () => {
      if (!status.paused) return false;
      status.paused = null;
      log('carrying on after the pause');
      if (status.state === 'standby') player.stop('ready');
      return true;
    },
    // Sends the video that is on to a place in it; answers where it went, or null.
    seekTo: (sec) => {
      const cur = status.current;
      if (!cur || status.state !== 'live') return null;
      const last = cur.duration ? Math.max(0, cur.duration - 30) : Math.max(0, sec);
      const to = Math.min(last, Math.max(0, Math.round(sec)));
      pendingSeek = to;
      log(`sent to ${Math.floor(to / 60)} min ${to % 60} s`);
      player.stop('seek');
      return to;
    },
    // Plays the video before this one again; answers its title, or '' when there is none.
    previous: () => {
      const cur = status.current;
      if (!cur || status.state !== 'live') return '';
      const not = new Set([cur.videoId, data.plan.held ? data.plan.held.videoId : '']);
      const prev = data.history.find((x) => !not.has(x.videoId) && data.videos[x.videoId]);
      if (!prev) return '';
      pendingPrev = prev.videoId;
      log(`back to the video before: ${prev.title}`);
      player.stop('previous');
      return prev.title;
    },
    // Puts a video at the front of the queue, to play when the one that is on ends.
    playNext: (videoId) => {
      data.plan.queue = [videoId, ...data.plan.queue.filter((id) => id !== videoId)];
      store.save();
    },
    // Moves a row of the Up next list (lib/up-next.js). ids: the list as the page showed it,
    // which has to be the list as it still is.
    moveNext: (ids, from, to) => {
      settle();
      const c = ctx();
      const rows = upcoming(data.plan, c, ids.length, Date.now(), status.current);
      if (rows.length !== ids.length || rows.some((r, i) => r.videoId !== ids[i])) return { error: 'The list has changed. Try again.' };
      const pool = new Set(rotationIds(c.videos, c.sources, c.nowMs, c.minSec, data.plan.schedule));
      const done = moveUpNext(data.plan, rows, from, to, (id) => pool.has(id));
      if (done.ok) store.save();
      return done;
    },
    restart: () => cycle('asked for by hand'),
    // Whether Enhanced Broadcasting can be used on this machine at all.
    get canEnhance() { return !!(enhance && enhance.available); },
    // For the chat bot's lines around a restart (lib/restart-notes.js): whether a video is
    // going out and for how long, and how far off the next restart on purpose looks.
    air: () => {
      const s = data.settings;
      const cur = status.current;
      const up = status.state === 'live' && !!player.pusher && !!cur;
      let forecastMs = null;
      if (up) {
        const leftMs = cur.duration ? Math.max(0, cur.duration - cur.position) * 1000 : null;
        // The video after this one only matters for a restart at this one's end, and the
        // warning is at most half an hour ahead, so it is only looked up that close to it.
        let nextMs = null;
        if (leftMs != null && leftMs <= 35 * MIN) {
          try {
            const next = upcoming(data.plan, ctx(), 1, Date.now(), cur)[0];
            const v = next && data.videos[next.videoId];
            if (v && v.duration) nextMs = Math.max(0, v.duration - (next.startSec || 0)) * 1000;
          } catch { /* a forecast without the next video is still a forecast */ }
        }
        forecastMs = restartForecast({ ageMs: age(), everyMs: s.restartEveryHours * HOUR, waitMs: s.restartWaitHours * HOUR, limitMs: limitMs(s.sessionHours), leftMs, nextMs });
      }
      return {
        state: status.state, up,
        upMs: up ? Date.now() - Math.max(status.pushStartedAt || 0, cur.startedAt || 0) : 0,
        push: status.pushStartedAt || 0,
        forecastMs,
        down: status.state === 'restarting' ? downKind : '',
        title: cur ? cur.title : '',
        sending: !!player.pusher,
      };
    },
    // The title of what is on, worked out again and given to Twitch: its format, the
    // category or the video's own title was changed.
    retitle: () => { const cur = status.current && data.videos[status.current.videoId]; if (cur) announce(cur); },
    // For the alerts: is the stream going to Twitch, and for how long has it been sent.
    health: () => ({ toTwitch: !!player.pusher && isRtmp(player.pusher.target), pushAgeMs: status.pushStartedAt ? Date.now() - status.pushStartedAt : 0 }),
    revive: () => { status.notLiveSince = 0; return cycle('Twitch did not show the channel live'); },
    // Plays a video now: it goes to the front of the queue, which is ahead of everything, and
    // the current one is cut.
    playNow: (videoId) => {
      data.plan.queue = [videoId, ...data.plan.queue.filter((id) => id !== videoId)];
      data.resume = null;
      store.save();
      if (status.current) player.stop('skip'); else nudge();
    },
  };
}
