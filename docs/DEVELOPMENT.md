# Developer notes

To install and use Rerun 24/7, see the [README](../README.md).

Rerun 24/7 streams VODs to a Twitch channel 24/7. Sources are a YouTube channel's past
streams, playlists, single videos by address, and folders of files. Videos and playlists can
be scheduled. A shuffled rotation plays the rest of the time.

- Each video sets the category (Always On by default) and the title (the date and title of
  the original stream) as it starts.
- Twitch ends a broadcast at 48 hours. The service restarts it before that (47 hours by
  default), between two videos when possible.
- Shorts and anything under a set length (10 minutes) are skipped.
- Only the next couple of videos are on disk. Downloads are deleted after they play once
  the cache is over its size.

The project was first called Always On. Two names remain: the Twitch category setting, and
`ALWAYS_ON_HOME`, which the Windows app still reads alongside `RERUN247_HOME`.

## How it works

One `ffmpeg` (the pusher) holds the connection to Twitch for the whole broadcast. Each video
is played by its own `ffmpeg` (a feeder) that converts it to the stream's format and pipes
it to the pusher. `yt-dlp` lists the channel and downloads what is about to play.

    src/lib/             pure, tested rules: planner (what plays next), series (parts in
                         order), session (48 hours), titles, ffargs (ffmpeg command lines),
                         listing, settings, copies (recordings matched to videos), fragments
                         (fragmented recordings), shows (playlists for the Schedule page),
                         ts-gate (joining one video to the next), enhanced (Enhanced
                         Broadcasting), encoder-pick (Encoder: Automatic), ytdlp-update
                         (yt-dlp self-update results)
    src/player.js        the ffmpeg processes
    src/enhance.js       reads the PC's hardware and asks Twitch what to send
    src/encoder-pick.js  trial-runs the machine's hardware encoders
    src/library.js       sources, videos, the download cache, recordings folders
    src/ytdlp.js         every yt-dlp call
    src/ytdlp-install.js installs yt-dlp into the data folder and keeps it current
    src/fragmented.js    seeks inside a fragmented recording
    src/engine.js        the main loop
    src/twitch.js        sign-in, title, category, start time
    src/http.js          the control page's API
    public/              the control page (Bootstrap 5, Bootstrap Icons and three fonts,
                         all vendored in public/vendor)

**What plays next**, in priority order: the queue, a scheduled showing, the video a showing
interrupted, the rotation. The queue is what somebody asked for by hand (Play next, Play
now, `!queue`), so it goes ahead of a showing that is due and between the episodes of one
that is on. The showing plays after it. A showing is a video, a whole playlist, or the next episodes of a
playlist (each playlist remembers its next episode). It runs once, every day or on chosen
weekdays. By default it starts on its minute and the interrupted video resumes afterwards.
The rotation skips the episodes of a playlist that has a repeating time, which keeps parts
from playing out of order.

**Repeat showings** (`again`, such as 8 and 16). The same episodes play again that many
hours after each showing, for viewers in other time zones, as long as they total no more
than `againMaxMin`. The playlist advances once, with the first showing. A repeat waits for a
showing that is still on and is dropped past the grace period. An 8 PM Eastern showing can
repeat at 4 AM (evening in Sydney) and noon (evening in Europe).

**Fill-ins** (`fill`, "Fill-in: only when there is room for it"). The showing plays only if
it ends before the next showing that isn't a fill-in starts. Otherwise it is skipped that
time, the rotation plays, and its playlist does not advance. The public page lists the gaps
between showings as "Past streams, picked at random".

**Series order.** `src/lib/series.js` reads the order from titles wherever an order is
built (the rotation, a playlist): numbered parts, the second half of a stream that ran past
YouTube's 12 hours (it plays right after the first), and an edited series named
"Episode | Game" (upload order). A series whose titles share nothing can't be read this
way. Put it in a playlist and schedule that.

Two streams with the same day in their titles are ordered by when each went live. A YouTube
listing only gives a rough age. The service fetches each video's details once in the
background, one every 12 seconds (`DETAIL_GAP_MS`), and pauses for an hour after three
refusals in a row. The date shown on air is the one in the title. A stream that starts in
the evening and runs past midnight is titled with the day it ended.

A playlist that numbers its own videos plays by those numbers wherever in the title the
number is ("THE EPIC FINALE - VOD - Silent Hill f - Part 4"), since YouTube playlists are
often kept newest first (`byNumber` in `src/lib/planner.js`). That needs at least two
numbered titles, no number twice, no dates in the titles and at most one video without a
number. Only the playlist's own order is read this way. In the rotation, parts are still
grouped by what their titles open with.

A playlist's episodes can also be ordered manually. The show's panel on the Schedule page
has an Episode order list (`source.order`), also reached from "Change the episode order" in
the show's menu. Videos added to the playlist later go to the end.

**Moving a row of Up next** (On air, drag or the arrows; `src/lib/up-next.js`). The list
is a forecast, so a move changes one of the two things the forecast is made from. A row
dropped above a showing or among queued rows is queued at that place. A row dropped among
rotation rows changes the rotation's order (`plan.bag`). A showing's episodes and the
video that carries on after a cut keep their places, and nothing goes between two scheduled
rows. The page sends the list it showed, and the move is refused when that is no longer
the list.

**Local recordings** play in place of the download (Sources, "Recordings you already
have"). A file is matched to a video by the YouTube id at the end of its name. A folder set
as one playlist's recordings is matched by order and length: the files in name order against
the episodes. One whole stream can cover the two parts YouTube holds of it. The file then
plays once, under the first part, and the second part is skipped. A file that matches no
video is not played, and any file can be excluded.

yt-dlp saves a Twitch recording as a fragmented file with no index, and ffmpeg takes over a
minute to seek ten minutes into one. `src/fragmented.js` finds the fragment for a timestamp
itself (about a second) and hands ffmpeg the file from there.

To watch the stream on the LAN, open `http://<address>:8780/preview.ts` in VLC. With
`preview` as the Twitch server everything plays and nothing is sent to Twitch.

## Run it from source

Node 22 or newer.

    npm install          # only brings an ffmpeg for testing
    npm test
    npm run smoke        # plays test clips through the real pipeline into a file
    npm run sim:enhanced # Enhanced Broadcasting in the engine, against stand-ins (a minute)
    npm run sim:encoder  # the automatic encoder choice in the engine, against stand-ins
    npm run smoke:tracks # three qualities through the real pipeline into a file. Needs
                         # FFMPEG_PATH set to an ffmpeg that writes them (9.1 does, 6.1 doesn't)
    npm start            # control page on http://localhost:8780

Setting the Twitch server in Settings to a file path (for example `C:/temp/out.flv`) writes
the stream to that file and sends nothing to Twitch.

On Linux, put the system ffmpeg on the PATH (`apt install ffmpeg`) before the smoke test.
The tests otherwise use `ffmpeg-static`, whose Linux build crashes reading a stream from a
pipe. Its Windows build is fine.

## Docker on Linux

    docker compose up -d --build
    # then open http://<its address>:8780

`docker-compose.yml` mounts `./videos` as the videos folder. The lines for an Intel graphics
chip are commented out.

1. Settings, Stream: paste the rerun channel's stream key. The encoder defaults to
   Automatic, which tries Quick Sync and then VAAPI once the `devices` lines are in.
2. Settings, Twitch account: type the rerun channel's name, press Connect under "The rerun
   channel" and enter the code at twitch.tv/activate in a browser signed in as that channel.
   Sign-ins use Rerun 24/7's own Twitch app (`src/lib/twitch-app.js`). A Client ID typed in
   Settings replaces it (register an app at dev.twitch.tv/console with redirect
   `http://localhost` and client type Public).
3. Sources: add the YouTube channel, and use Find its playlists for playlists to schedule.
4. Press Go live.

On Twitch, tick Rerun in the channel's stream info once.

## The Docker kit for Windows

`npm run pack:kit` writes `dist/rerun247.zip`: the program, the Dockerfile and the contents
of `kit/`, for a Windows PC with Docker Desktop. It contains no data, sign-ins or schedule
page. The user unzips it, double-clicks `start.bat`, names their videos folder and follows
"Getting started" on the page. `kit/README.txt` is the quick start.

**Basic and Advanced views** (`public/simple.js`) are switched at the top right and
remembered per browser. A new install opens in Basic, where Sources and Library are one tab
(Videos) and each page shows the everyday settings. An install that was already running
opens in Advanced. After a page is drawn, the parts named in `ADVANCED` are marked and the
stylesheet hides them in Basic. A hidden setting keeps its value on save. A new setting
shows in both views until it is added to that list. "Set up a schedule" is a four-question
walkthrough that saves ordinary schedule entries.

**Appearance** (`public/theme.js`, loaded in the head to avoid a flash) is under Settings,
Appearance and accessibility, and is stored per browser: light or dark, high contrast, and a
font. The defaults follow the system. Every color is a named variable at the top of
`public/style.css`, and high contrast is a second set of those values. New UI is covered as
long as it uses the variables. The fonts are OpenDyslexic, Atkinson Hyperlegible and Lexend
(SIL Open Font License, license text in `public/vendor/fonts`). A font file is fetched only
when chosen. OpenDyslexic is about two thirds wider than the default font. The page is
drawn slightly smaller with it, and the top bar wraps to two rows in a narrow window.

Differences from the plain Docker setup, all from the same code:

- **No yt-dlp at first.** The image is built with `WITH_YTDLP=0`. A button on the Sources
  tab installs the standalone build from yt-dlp's releases, verified against the release's
  SHA-256 list, into `data/tools`. Until then the page hides download-only settings.
- **Folder picker.** The compose file mounts one folder read-only as `/media` and the page
  browses it (`MEDIA_ROOT`). Container paths are not shown.
- **Password set on the page** (Settings, or the first steps). A salted hash is stored in
  `data/admin.json`. Deleting that file removes the password. `ADMIN_PASSWORD` still works
  and takes precedence.
- **Time zone set on the page** (Settings, Clock) in place of `TZ`. The first steps offer
  the browser's zone when it differs.
- **Tag colors are settings.** A new install starts neutral. An older install keeps its
  colors.
- **Listens on `127.0.0.1` only** until `LISTEN=0.0.0.0` is added to `.env`.

Docker Desktop can't pass the graphics card to the container, and the kit encodes on the
processor.

## The Windows app

`desktop/` is the same service inside an Electron app, for a Windows PC without Docker. It
has run live for an hour at a time. It hasn't had a multi-day run.

```
cd desktop
npm install        # Node 22.12 or newer, for Electron 45
npm start          # run it from source
npm run dist       # dist/desktop/Rerun247-Setup-<version>.exe (unsigned)
```

- **The service is a separate process.** `desktop/main.js` forks `src/index.js` with the
  app's own Node (24) and shows its page in a window. The page listens on `127.0.0.1`. The
  tray menu's "Let other devices at home open the page" restarts the service on every
  address.
- **Quit sends the service a `shutdown` message** and waits up to 25 seconds. A kill on
  Windows ends a process immediately and nothing would be saved. If the app dies, the
  service notices the lost link and stops. A service that exits unexpectedly is restarted
  with a growing delay.
- **Single instance.** The lock is taken on the first lines of `main.js`, right after the
  two lines that name the data folder (the lock is per data folder).
  `RERUN247_HOME=<folder>` runs a separate copy on its own folder.
- **ffmpeg is downloaded on first start.** It is GPL and can't ship in the installer.
  `desktop/lib/ffmpeg-get.js` fetches one pinned build from its builder's GitHub release
  into `data/tools`, with its license, and keeps it only if the SHA-256 matches.
  `FFMPEG_PATH` overrides it. Updating ffmpeg means a new address, size and hash in that
  file.
- **Any folder on the PC can be a source**, picked in the native dialog (`window.desktop`
  from `desktop/preload.js`, `MEDIA_ROOT=off`).
- **yt-dlp** is installed from the Sources tab as in the kit. It needs a JavaScript runtime
  for YouTube and uses the app's (`YTDLP_JS_RUNTIME`).
- **The tray icon** keeps the app running with the window closed. The PC is kept awake
  while the stream is on. "Start with Windows" is in the tray menu of an installed copy.
- Data is in `%APPDATA%\Rerun247\data` and the log in `%APPDATA%\Rerun247\logs`.
- The machine card has no temperature on Windows. The encoder list is Automatic, Software,
  NVIDIA, Intel Quick Sync and AMD. `h264_amf` is untested (there was no AMD card to test
  on).
- `desktop/icon.png` is the logo (see The logo).
- **Updates** come from this repository's releases through `electron-updater` (rules and
  wording in `desktop/lib/updates.js`, tested). A new version downloads in the background
  and then waits. The user is asked once, in a dialog when the window is open or a tray
  notification when it isn't. "Later" installs it at the next quit. A live broadcast is
  only restarted for an update when the user agrees. `RERUN247_UPDATE=off` disables
  updates. `RERUN247_UPDATE_URL` points at a folder of update files served over http, for
  testing. A release must include `latest.yml`.

## The logo

The source drawing is `art/logo.png` (2000 px). `node scripts/make-mark.mjs` generates
every image the app uses from it. Run it again when the drawing changes. It writes
`desktop/icon.png` (window, tray, installer), `public/mark/logo.png` (the page's tab icon),
and the logo's four parts as colorless masks (`public/mark/disc.png`, `ring.png`,
`shadow.png`, `figure.png`). The top bar stacks the four masks and fills each with a theme
color (`.logo` and the `--mark-*` variables in `public/style.css`). The class isn't named
`mark` because Bootstrap styles that name as a highlighter.

## Environment

| Name | What |
|---|---|
| `DATA_DIR` | where settings and downloads are kept (`/data` in the container) |
| `PORT` | the control page's port, 8780 |
| `ADMIN_PASSWORD` | a password for the control page. Overrides one set on the page |
| `MEDIA_ROOT` | the folder the page may browse for folders of videos (`/media`), or `off` |
| `HOST` | the address the control page listens on. Every address when unset |
| `YTDLP_JS_RUNTIME` | a Node binary yt-dlp may use as its JavaScript runtime |
| `STREAM_KEY`, `TWITCH_CLIENT_ID` | set these here in place of typing them on the page |
| `TWITCH_SHARED_CLIENT_ID` | replaces the built-in Twitch app (for a fork, or testing) |
| `TWITCH_CLIENT_SECRET` | only for a Twitch app of the Confidential type |
| `YTDLP_ARGS` | extra options for every yt-dlp call |
| `YTDLP_AUTO_UPDATE` | `1` keeps yt-dlp current, once a day (see yt-dlp updates) |
| `FFMPEG_PATH`, `YTDLP_PATH` | where the tools are, if not on the PATH |
| `RERUN247_ENHANCED_URL` | replaces Twitch's Enhanced Broadcasting configuration service (for testing) |

## On-screen graphics

Settings, On-screen graphics turns on a tag in the top right corner of the picture. "Now
playing" shows with the stream's date when a video starts and every half hour. "Up next"
shows with the start time for the last five minutes before the next video or showing. A
showing of a series uses the playlist's name. The bottom of the picture is left clear for
captions.

The tag is a small image in `data/gfx` that the video pipeline re-reads five times a second
(`src/graphics.js` draws it, `src/lib/graphics.js` has the rules and the look). The
typeface is Inter (SIL Open Font License, `assets/fonts/LICENSE.txt`).

## Chat bot

The Chat tab turns on a bot that answers commands in the rerun channel's chat. It is off by
default. With a second sign-in under Settings, Twitch account, "Chat bot account", it
answers as that account (make it a moderator of the rerun channel). Without one it answers
as the channel. A channel sign-in made before the bot existed has to be redone, because
chat needs two more scopes (`user:read:chat`, `user:write:chat`).

There are two sign-ins because Twitch only accepts a title or category change from the
channel's own account. The channel named in Settings is looked up by name with whichever
sign-in exists. The bot account alone is enough for chat, the schedule page link and the
live check. Only the title needs the channel's sign-in. If the channel sign-in was made
with a different account than the one named, the page says so and that sign-in is not used
to set a title. "It is the chat bot" moves it to the bot slot. The sign-ins are
`twitch.json` and `twitch-bot.json` in the data folder.

| Command | Who | What it does |
|---|---|---|
| `!nowplaying`, `!np` | everyone, every 120 s | Shows the Now playing banner for 10 seconds and says what is on |
| `!upnext`, `!un` | everyone, every 120 s | Shows the Up next banner and says what follows and when |
| `!schedule` | everyone | What is still to come today, and the link to the week |
| `!when <show>` | everyone | When a show is on next |
| `!vod` | everyone | The current video on YouTube |
| `!live` | everyone | The main channel, and whether it is live |
| `!commands` | everyone | The list |
| `!skip`, `!pause`, `!play`, `!restart`, `!previous` | moderators | Next video, pause, resume, start the video over, the previous video |
| `!rewind`, `!ff`, `!seek` | moderators | Back or forward by a length of time, or to a time in the video |
| `!queue <words or link>` | moderators | Plays a video next |
| `!tag off`, `!tag on` | moderators | Hides or shows the banner |

Every name, switch, cooldown and level is on the Chat tab. The table shows the defaults. A
command can be set to everyone, subscribers, VIPs, moderators or the channel only, and each
level includes the ones above it. Moderators and the channel skip cooldowns. A VIP given
`!skip` still has the cooldown.

**Custom commands** are on the same tab: up to five names, who can use it, the cooldown,
and the reply. Placeholders: `{user}` (who typed it), `{touser}` (the name typed after the
command, or who typed it), `{title}`, `{date}`, `{next}`, `{nexttime}`, `{vod}`, `{link}`
(the schedule page), `{main}` (the main channel) and `{channel}`. There can be 50 custom
commands. A built-in command's name can't be reused. A reply never starts with `/`, `.` or
`!`, including after the placeholders are filled in.

A command that is off, not allowed for the user or on cooldown gets no reply. A pause shows
the standby picture and ends after 30 minutes. The bot also announces when the main channel
goes live and posts a line every half hour while chat is active. "Try a command" on the tab
runs a command without Twitch.

The bot reads chat over Twitch's EventSub WebSocket and writes with Send Chat Message. Both
are outgoing connections. Rules and wording are in `src/lib/chat-commands.js` (tested), the
connection is `src/chat.js`, and `npm run sim:chat` runs the bot against a stand-in Twitch.

## Between videos, and the periodic restart

**Fade.** Settings, On-screen graphics, "Fade to black between videos". Each video fades in
from black and out to black, picture and sound, over that many seconds (0, the default, is
a plain cut). The fade is part of the video's ffmpeg filters (`fadeFilters` in
`lib/ffargs.js`), applied after the corner tag. The fade out needs the file's real length
and is only added when that was measured (a download, a local file, a recording). Otherwise
the video only fades in. The fade out ends half a second before the end, to allow for a
length rounded to the second. A skip or a cut-in is a plain cut.

**Restart.** Settings, Restart and downloads, "Also restart it every (hours)" and "Let a
video finish first if it ends within (hours)" (`plannedRestart` in `lib/session.js`,
tested). With 8 and 2, the broadcast restarts between two videos once it is 8 hours old. A
video playing at 8 hours that ends by 10 finishes first. A longer one is interrupted at 8
hours and resumes from the same spot after the restart. A restart between videos happens up
to 2 hours early when the next video would otherwise be interrupted and would fit in a new
broadcast. 0 leaves only the restart before Twitch's 48 hour limit.

**Chat lines around a restart** (Chat tab, "Around a restart", on with the chat bot unless
turned off). The bot posts a warning a set time before the restart (5 minutes by default),
a line as it restarts, and a line once a video has been playing again for 20 seconds, with
the video's name and YouTube link.

- The warning is only for restarts that can be predicted: the periodic one and the one
  before Twitch's limit. `restartForecast` in `lib/restart-notes.js` (pure, tested against
  `plannedRestart`) works out the time left from the broadcast's age, what remains of the
  current video and the length of the next.
- A manual restart, or one caused by a settings change, gets the other two lines. Stopping
  and starting the service does too, including for an update (`chat.stopping()`, three
  seconds at most).
- The Windows app posts nothing when it is closed. It posts the back line when it starts
  with the stream on.
- A dropped connection gets only the back line.
- Each line is posted once per broadcast, and the back line at most once in three minutes.
- All three can be reworded. `{minutes}` works in the warning. All of them take the custom
  command placeholders except `{user}` and `{touser}`. An empty placeholder is removed, and
  a back line with no title drops the sentence that names it.

`npm run sim:chat` runs the three lines against a stand-in Twitch.

**The join.** Every video's timestamps start at zero. The pusher shifts each new run to
continue from the previous one, at the first packet whose timestamp goes backwards. ffmpeg
only emits a video frame once it has seen the start of the next one, which leaves the old
video's last frame buffered when the new video begins. With an encoder that uses no
B-frames, audio from the new video arrives first. The pusher applied the shift, then
shifted the old frame too, then shifted the new video's frames a second time. The result
was a gap as long as the previous video at every change. The software, NVIDIA and Quick
Sync settings use B-frames and never showed it. The AMD settings use none. It reproduced
with one track and with three, on ffmpeg 6.1 and 9.1.

`src/lib/ts-gate.js` (tested) fixes it, and every feeder is piped through it. At the start
of a video it passes each video track's first two frames, which flushes the buffered frame,
and only then the audio and everything after. Anything unexpected opens the gate.
`npm run smoke` checks the real pipeline's joins for a gap or a backwards step.

## Enhanced Broadcasting

Twitch's name for a stream that carries several qualities, each encoded on the streamer's
PC. Twitch serves them as the quality menu without transcoding. It is a setting (Settings,
Stream, Advanced), off by default. The Windows app has it. The Docker version has it when
its image is built with ffmpeg 8 (the last part of this section), and that has not been run yet.

**The exchange** (`src/lib/enhanced.js`, pure and tested, with `src/enhance.js` making the
request). Before a broadcast starts, the app posts a description of the PC to
`https://ingest.twitch.tv/api/v3/GetClientConfiguration`: the stream key, the client name
and version, the processor, memory, Windows version, each graphics card with its ids,
memory and driver version, the picture size and rate, and the two limits if set
(`enhancedTracks`, and `enhancedBitrateK` in kbps, 0 for no limit). Twitch answers with a
list of encoder configurations (size, rate, bitrate, B-frames, keyframe interval, preset,
profile), the audio bitrate, the ingest address and a configuration id, which is appended
to the stream key as `?clientConfigId=`. A status of `error` carries a message that the
page shows. OBS does the same exchange. Its source was read for the shape of the request
and none of its code is used. The client identifies itself as `rerun247`. The hardware is
read once per run. On Windows that is one PowerShell command (`Get-CimInstance` and two
registry reads). On Linux it is the machine's own files (`askLinux` in `src/enhance.js`,
with `linuxCapabilities` in `src/lib/enhanced.js` shaping it the way OBS does from Linux):
the chips with a render node in `/sys/class/drm`, named from `pci.ids`, the processor from
`/proc/cpuinfo`, the distribution from `/etc/os-release`, and the driver name ffmpeg prints
when it opens the VAAPI device.

**The answer is validated before it reaches a command line** (`readTrack`). Numbers are
clamped, presets and profiles come from allow-lists, a codec other than H.264 is refused,
and the ingest address has to be one of Twitch's (`twitchIngest`). The request and the
answer are never logged because both can carry the stream key.

**Encoding the qualities** (`tracksGraph` and `trackEncoder` in `lib/ffargs.js`). The
picture is composed once at the stream's size on the processor, with the tag and the fade,
then split. Each quality is scaled to its own size and rate and encoded with its own
settings (`-b:v:2` and so on). Keyframes are forced at the same timestamps in every quality
(a fixed interval, no scene-change keyframes), which players need to switch quality
cleanly. The feeder writes one video stream per quality, largest first, plus the audio. The
standby picture is made the same way. The pusher maps them all into one FLV. ffmpeg 9.1
(the app's) writes multi-track FLV. 6.1 refuses a second video stream, which is why
`npm run smoke:tracks` needs `FFMPEG_PATH` set to a newer ffmpeg than npm installs.

**Fallback to one quality** (`enhancedPlan` and `dropEnhanced` in `src/engine.js`, with
every case covered by `npm run sim:enhanced`). The stream goes out in one quality when:

- the machine is neither Windows nor Linux, or its ffmpeg can't send several video streams
  in one FLV
- the server in Settings isn't Twitch's (the preview, a file)
- Twitch doesn't answer within ten seconds, refuses the PC, or returns a single quality
- the first video or standby picture fails immediately (treated as the encoder refusing
  that many encodes)
- the stream drops within twenty seconds of starting in several qualities

The last two restart the broadcast in one quality and leave Enhanced Broadcasting off until
the next deliberate restart (manual, timed, or a settings change). The On air tab's
Broadcast card lists the qualities going out, or the reason there are none.

**Tested.** Live on a test channel for seven minutes: five qualities from an NVIDIA RTX
4060, nine video changes, full speed, no dropped frames, all five in the player's menu.
That run used a script around the engine. The Windows app later ran three qualities live
for an hour with one video change.

**Untested.** Quick Sync, AMD and VAAPI (`h264_qsv`, `h264_amf`, `h264_vaapi`) are written
from ffmpeg's documentation and OBS's names. A broadcast of many hours in several qualities has not been
run. HEVC and AV1 are not requested. There is no vertical second picture ("dual format").

**Docker on Linux.** Tried once, on an Intel N100 (Alder Lake-N UHD Graphics, 2026-12-31).
The image built with jellyfin-ffmpeg 8.1.4, the check at the start passed, the chip and its
driver were read, and Twitch answered: "Your GPU is not currently supported by Twitch
Enhanced Broadcasting." The broadcast went out in one quality, with the Quick Sync chain
on ffmpeg 8 at full speed across a video change. So the several-quality chain below has
never run, and it needs a chip Twitch accepts. What is written:

- **The image needs ffmpeg 8.** The default image has jellyfin-ffmpeg 7, which refuses a
  second video stream in FLV. Build with
  `docker compose build --build-arg FFMPEG_PACKAGE=jellyfin-ffmpeg8`. At its start the
  service writes two tiny video streams into one FLV (`muxTrialArgs`) and offers the
  setting only if that works.
- **Twitch's answer.** Twitch decides by the graphics chip. Which encoder it names for an
  Intel chip it accepts on Linux isn't known. Quick Sync names map to
  `h264_qsv`. A VAAPI name maps to `h264_vaapi`, or to `h264_qsv` when that is the
  machine's encoder, since both reach the same chip.
- **On the chip from start to finish** (`gpuTracksGraph` in `lib/ffargs.js`). When every
  quality is Quick Sync's and the video fits the chip chain, the picture is made as for one
  quality, then split, and each smaller quality is scaled on the chip (`scale_qsv`). A
  video this fails on is played again with the picture made on the processor and only the
  encoding on the chip, the way the Windows app does it. If that fails too the broadcast
  restarts in one quality.
- **The chip needs to be in the container** (`/dev/dri` in `docker-compose.yml`).
  Without it the On air tab says no graphics chip was found.

## yt-dlp updates

YouTube changes often and an old yt-dlp gets its downloads refused (HTTP 403). With
`YTDLP_AUTO_UPDATE=1` (the Docker image and the Windows app) the service runs `yt-dlp -U`
at start and once a day. A copy from yt-dlp's own releases updates itself. A copy installed
with pip or a package manager, or one in a folder the service can't write to, refuses.

`src/lib/ytdlp-update.js` (pure, tested) parses the `-U` output. When the copy in use can't
update itself and a newer version exists, `keepCurrent` in `src/ytdlp-install.js` downloads
the release build into `data/tools`, the same way the Sources tab's button does.
`findYtdlp` prefers that copy from then on. The copy on the PATH is left alone. If no copy
can be downloaded (no build for the machine, `YTDLP_PATH` is set, GitHub unreachable), the
Sources tab shows a notice with the reason, and a retry button where one applies. If the
latest version is unknown, as with no network, nothing is flagged.

When the version in use changes, `retryFailed` in the library retries every video the old
copy couldn't download. A failed download otherwise backs off for up to a day.

Tested from source and in the packaged app on a PC with a pip copy on the PATH, and with
the download address pointed nowhere. Untested: a copy in a read-only folder, and Linux.

## The automatic encoder

Automatic is the Encoder setting's default for a new install. An install saved earlier
keeps the encoder it had until Automatic is chosen.

A graphics card's name doesn't say whether it can encode. The card can be too old, the
driver missing, or ffmpeg built without support. The hardware is therefore not inspected.
Each candidate encoder encodes half a second of a test pattern at the stream's size and
rate, with the same options a video gets (`trialArgs` in `lib/ffargs.js`), and the first
that succeeds is used. The order is NVIDIA, AMD, Quick Sync on Windows and NVIDIA, Quick
Sync, VAAPI on Linux, then x264 on the processor. The order and the cache are in
`src/lib/encoder-pick.js` (pure, tested) and the trials in `src/encoder-pick.js`.

The trials run once, at the engine's first tick, whether or not the stream is on. A failed
trial takes a fraction of a second (measured: NVIDIA found in 0.4 seconds, AMD and Quick
Sync rejected in 0.2 together). They run again for a different picture size or rate and
after a deliberate restart, never while a broadcast is up. Everything that plays gets the
chosen encoder in place of `auto` (`playSettings` in `src/engine.js`). The Enhanced
Broadcasting request uses it to decide which graphics card is listed first.

An encoder that passed its trial and then fails to start for a real video or the standby
picture is set aside, and the broadcast restarts with the next candidate (`nextEncoder`).
The video resumes from where it was. Only ffmpeg's encoder errors count
(`ENCODER_REFUSED`). An unreadable file is still treated as a bad file. With an encoder
chosen manually, nothing is tried or changed. `npm run sim:encoder` covers all of it
against stand-ins.

Tested on one PC (NVIDIA RTX 4060, no Intel or AMD graphics). AMD, Intel and Linux have
only run against stand-ins.

## Downloads

One video is downloaded at a time: the first of the coming videos that is not on disk (`library.work`, called every 8 seconds with the engine's `wanted()`). `downloadPlan` in `src/lib/download-plan.js` (pure, tested) says which download should run, and it is asked while one runs too. A download is stopped when another video is needed first (Play next, a row moved in Up next, a showing that came due) or when its own video is no longer coming. What it fetched stays on disk while the video is still wanted, and yt-dlp carries on from that file when its turn comes round. A download that is no longer wanted loses its part files at the next prune.

`ytdlp.stopDownload()` ends the download's own yt-dlp and no other run. On Windows `yt-dlp.exe` unpacks itself and runs as a second process, so the stop is `taskkill /T /F` on the process the service started. A stopped download throws with `stopped: true` and the library does not count it as a failure of the video. The service stops a running download when it shuts down.

The On air page has Pause downloads and Delete downloads (`POST /api/downloads { paused }`, `POST /api/downloads/clear`). Paused is kept as `downloadsPaused` in the saved state, so it holds across a restart. While it is on, a video that is on disk plays and one that is not leaves the standby picture up with a note that says why. Delete downloads removes every downloaded video and part file except the video on air and the one that is to carry on.

## Pages with a Save

Settings and Chat are saved as a whole. `saveBar` in `public/app.js` puts Save at the end of the page and floats it at the bottom of the window, with Discard, while `read()` answers something else than it did when the page was drawn. A page with unsaved changes is not redrawn by the three-second timer or by going to another tab and back. Settings carries its changed fields over when something on the page itself draws it again (Connect, the password). A new page with one Save uses `saveBar` and adds its name to the list under it. Dialogs keep their buttons in view and scroll their text.

## What ffmpeg said

A video or the standby picture that fails is logged with ffmpeg's own words
(`errorText` in `src/lib/ffargs.js`). ffmpeg 8 and later end every failure with the same
lines ("Task finished with error", "Nothing was written into output file"), and the cause
is a few lines above them, so those closing lines are dropped and the last three of the
rest are kept. Up to 0.2.2 the last three lines of all were kept. An NVIDIA encoder that
would not open was then logged with no reason, was not taken as the encoder refusing
(`ENCODER_REFUSED` in `src/engine.js` looks for "opening encoder"), Automatic did not move
on to the next encoder, and a video that failed that way was set aside as unplayable. With
an encoder picked by hand the page now says that it would not start.

## Stream and machine

The On air tab shows the bitrate going to the pusher, the encoding speed (1.00x is keeping
up), the service's total upload, processor load and temperature, memory and disk. The last
hour of bitrate, temperature and processor load are small charts (sampled every 15 seconds,
kept in memory). `src/machine.js` reads `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`,
`/proc/net/dev` (the container's own traffic) and the sensors under `/sys/class/hwmon`.
The rules are in `lib/machine.js` (pure, tested). Drive temperatures are usually missing
inside a container. On a PC without those files only the stream's own figures show.
`MACHINE_ROOT=<folder>` reads the files from a stand-in folder.

## The picture on the graphics chip

Linux only (Docker with an Intel chip passed in). The chain is VAAPI into Quick Sync. In
the Windows app and in Docker Desktop on Windows, Quick Sync only encodes and this chain is
not offered (`chipChain` in `src/player.js`).

With Intel Quick Sync as the encoder, the whole picture is made on the graphics chip:
decode (VAAPI), scale, the corner tag, the fade, and a zero-copy handoff to Quick Sync. The
processor handles the audio. With only the encode on the chip, 1080p60 took three of an
Intel N100's four cores. With the full chain it takes about 0.4 of a core.

It is the chain Jellyfin runs on the same ffmpeg build (`gpuGraph` in `src/lib/ffargs.js`).
`gpuFits` decides which videos qualify. The chain can't add bars, and the video has to be
the stream's aspect ratio. The chip also has to decode the codec (H.264, HEVC, VP9 and AV1
in their common profiles). Other videos use the software chain.

A hardware attempt that fails (an error, nothing written in 12 seconds, or an exit with
nothing written) is retried immediately in software (`src/lib/gpu-try.js`, with
`src/player.test.js` running the choice against a stand-in ffmpeg). After three failures in
a row the chip is left alone until the service restarts or the setting is toggled. A video
the chip encodes slower than realtime (under 93 seconds of video per 100 elapsed, over two
minutes) switches to software from where it was, along with every video after it
(`fellBehind`). The switch is in Settings, Stream. The "Picture made on" tile on the On air
tab shows which chain the current video uses. The standby picture always uses software.

## Random streams that play to their end

Settings, Rotation, "When a showing comes due during a random stream". Off, a showing set
to start on time cuts in and the random stream resumes after it. On, the random stream
plays to its end, the showings that came due play after it in order of their times, and the
next random stream starts once no showing is waiting. The week then runs behind its set
times after a long random stream and catches up in its gaps. The Schedule tab, the public
page and `!schedule` show a forecast of how the week will actually run (`forecast()` in
`lib/planner.js`), each showing with the time it was set for. A showing missed while the
stream was off is still dropped after the grace period (`plan.floor`, `stillOn`). A fill-in
doesn't wait. A repeat showing counts from when the showing actually started.

## The public schedule page

`!schedule` links to a page with the week in the viewer's time zone and an On now section
(what's on, how far along, what follows, or that the channel is off air). The page is
hosted on your own web server. `site/reruns/` is a static page and a small PHP receiver.
The service posts the week there whenever it changes and at least every ten minutes
(`src/publish.js`, with `src/lib/public-schedule.js` limiting it to names, titles and
times). The page treats a copy older than 25 minutes as the service being down. The
receiver requires the key in its `config.php`, which is also entered once on the Chat tab.

## Alerts and watchdogs

Settings, Alerts takes a Discord webhook address (write-only, like the stream key), an
optional Discord user ID to mention, and how often to repeat a lasting problem. The rules
are in `src/lib/alerts.js` (pure, tested), the sender is `src/alerts.js`, and
`npm run sim:alerts` runs it against stand-ins with a fake clock.

A problem is reported once it has lasted its hold time, again every six hours (a setting)
while it lasts, and once when it clears. A problem has cleared after two minutes without
it. Only the first message mentions anyone.

| Problem | Reported after |
| --- | --- |
| The stream is switched on and not reaching Twitch | 3 minutes (longer than a planned restart's gap) |
| Only the standby picture is on (no video is ready) | 10 minutes |
| The service is sending and Twitch does not show the channel live | 4 minutes |
| The stream is switched on with no stream key | 1 minute |
| The Twitch sign-in ran out | 1 minute |
| The chat bot is switched on and not connected | 5 minutes |
| The schedule page has not taken the week | 30 minutes |
| Less than 5 GB free where the videos are kept | 10 minutes |
| The processor is at 90 °C or more | 10 minutes |
| The video is made slower than it plays (under 95% over two minutes) | 3 minutes |

Reported once, as they happen: the stream being switched off or on (from the page or a chat
command), and the service starting, with whether the previous stop was clean (an update, a
restart) or not (a crash, a power cut) and how long it was down. That comes from
`data/alive.json`, written every minute and marked on a clean stop. The On air tab lists
current problems with or without a webhook.

Automatic recovery: a video that stalls is skipped after 45 seconds (`src/player.js`), a
dropped Twitch connection is retried with a growing delay, a video that won't download is
skipped, and Docker restarts the container if the service dies. If Twitch shows nothing for
ten minutes while the service is sending, the broadcast is restarted, at most once per half
hour (`shouldRevive`).

**External watchdog.** The service can't report that the machine or its internet connection
is down. `site/reruns/watch.php` on the web server does. Cron runs it every five minutes.
When `schedule.json` hasn't been written for 25 minutes it sends the alert, repeats every
six hours, and sends one more when the service is back. The service passes the webhook
address with the week (`X-Alerts` header). `update.php` stores it in `alerts.dat`, encrypted
with the key in `config.php`. One-time setup on the web server:

```
touch alerts.dat && chmod 666 alerts.dat
crontab -e   # */5 * * * * /usr/bin/php /var/www/html/reruns/watch.php >> ~/reruns-watch.log 2>&1
```

`WATCH_DRY=1 php watch.php` prints what it would send. Not covered: Twitch being down for
everyone, and a stream that is live with a wrong or frozen picture.

## Making a release

1. Set the version in `desktop/package.json` and `package.json`, run `npm install` in both
   folders to update the lockfiles, and commit.
2. `cd desktop && npm run dist` writes `dist/desktop/Rerun247-Setup-<version>.exe`, its
   `.blockmap` and `latest.yml`. `npm run pack:kit` (from the top folder) writes
   `dist/rerun247.zip`.
3. `gh release create v<version>` with those four files. The Windows app reads
   `latest.yml` from the newest release that isn't a draft or a pre-release. A published
   release reaches every installed copy within six hours.

The installer isn't signed. Windows shows its unknown publisher warning, and the updater
verifies the download against the SHA-512 in `latest.yml`.
