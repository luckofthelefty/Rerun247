<img src="public/mark/logo.png" alt="" width="96">

# Rerun 24/7

Rerun 24/7 streams your old VODs to a Twitch channel nonstop.

Give it a folder of recordings, or a YouTube channel or playlist. Put shows on a schedule if
you want, and anything not scheduled plays shuffled. It runs on your own PC or a home
server. It's free and needs no account.

![The On air tab: what is playing now and what comes next](docs/pictures/on-air.png)

> **Early release.** The Docker version has run a channel for days at a time. The Windows
> app is newer and less tested. If something doesn't work, please
> [open an issue](https://github.com/luckofthelefty/Rerun247/issues).

## What it does

- **Schedule and shuffle.** A show is a folder or a playlist. Give it days and a time and
  its videos play in order, one or several per showing, picking up where it stopped.
  Anything not on the schedule plays shuffled.
- **Parts in order.** Multi-part streams play in order, and a stream that was split in two
  plays as one.
- **Title and category.** Each video goes out under the date it was first streamed and the
  title it had, in the Always On category or one you choose.
- **Restarts before Twitch's 48 hour limit**, between two videos when it can. It can also
  restart every few hours.
- **Chat bot.** `!nowplaying`, `!upnext`, `!schedule` and `!vod` for everyone. `!skip`,
  `!pause`, `!rewind` and `!queue` for moderators. You can add your own commands.
- **Now playing and Up next** in a corner of the stream, in your colors.
- **A quality menu for your viewers (Windows app).** With Twitch's
  [Enhanced Broadcasting](#enhanced-broadcasting) your graphics card encodes the stream in
  several qualities (1080p, 720p, 480p and lower).
- **Discord alerts** when the stream stops reaching Twitch, a sign-in runs out or the disk
  fills up.
- **Basic and Advanced views.** Basic has the everyday settings. Advanced has all of them.
- **Light and dark themes, high contrast, and easier-to-read fonts** including
  OpenDyslexic.

## Get it

### Windows app

1. Download `Rerun247-Setup-x.y.z.exe` from the
   [latest release](https://github.com/luckofthelefty/Rerun247/releases/latest) and run it.
2. Windows will warn about an unknown publisher because the installer isn't signed yet.
   Choose **More info**, then **Run anyway**.
3. On first start the app downloads ffmpeg (about 120 MB, once).

The app sits in the system tray by the clock. Closing the window leaves the stream running.
Quit in the tray icon's menu ends it. It updates itself and asks before restarting a live
stream.

### Docker Desktop on Windows

Download `rerun247.zip` from the
[latest release](https://github.com/luckofthelefty/Rerun247/releases/latest), unzip it,
double-click `start.bat` and follow the `README.txt` inside.

### Docker on Linux (a home server, a NAS, a mini PC)

```
git clone https://github.com/luckofthelefty/Rerun247.git
cd Rerun247
mkdir videos              # or change the folder in docker-compose.yml
docker compose up -d --build
```

Open `http://<its address>:8780` and set a password for the page under Settings. On a
machine with an Intel graphics chip, uncomment the `devices` lines in `docker-compose.yml`.

## First steps

1. **Choose your videos.** Pick a folder of recordings. Each folder inside it can be its
   own show.
2. **Paste your Twitch stream key** from the rerun channel's Creator Dashboard (Settings,
   Stream). Use a second channel for reruns.
3. **Put a show on the schedule** (optional).
4. **Go live.**

![Setting up a first schedule](docs/pictures/first-schedule.gif)

[Watch as a video](docs/pictures/first-schedule.mp4)

| | |
|---|---|
| ![The week on the Schedule tab](docs/pictures/schedule.png) | ![Picking the days in the walkthrough](docs/pictures/walkthrough-days.png) |
| ![The chat commands](docs/pictures/chat.png) | ![On air in dark mode](docs/pictures/on-air-dark.png) |

**Try it without going live.** Switch to Advanced, open Settings and type `preview` as the
Twitch server. The On air tab gives an address to watch in VLC.

**On Twitch, once.** Tick *Rerun* in the rerun channel's stream info.

**Title and category.** Open Settings, Twitch account, press Connect and type the code
Twitch shows.

**Chat bot.** Turn on *Answer commands in chat* on the Chat tab. The bot answers as the
rerun channel. To have a separate bot account answer:

1. Open Settings, Twitch account, and press Connect under *Chat bot account*.
2. Open [twitch.tv/activate](https://www.twitch.tv/activate) in a browser signed in as the
   bot account and type the code. A private window keeps your other sign-in out of the way.
3. In the rerun channel's chat, type `/mod` and the bot's name.

**Videos from YouTube** need yt-dlp, a separate free program. The Sources tab (Advanced)
installs it and keeps it up to date. The app keeps only the next couple of videos on
disk.

## Enhanced Broadcasting

Twitch gives partners a quality menu on every stream. Other channels get one only when
Twitch has room. With Enhanced Broadcasting your PC encodes every quality itself and
viewers always get the menu.

It's in the Windows app and off by default. The Docker version has it when you build the
image with ffmpeg 8 (`docker compose build --build-arg FFMPEG_PACKAGE=jellyfin-ffmpeg8`).
To turn it on:

1. Switch to **Advanced** (top right) and open **Settings**.
2. Under **Stream**, set **Enhanced Broadcasting** to On and press **Save settings**. The
   broadcast restarts and the video picks up where it was.
3. The Broadcast card on the **On air** tab lists the qualities going out, for example
   "1080p60, 720p60, 480p30, 360p30, 160p30".

- **Twitch chooses the qualities** each time a broadcast starts, from a description of
  your PC. **Most qualities to send** and **Most bitrate in all** limit it for a slower
  upload or an older graphics card. Five qualities of a 1080p60 stream need about 10,000
  kbps of upload.
- **It needs a graphics card that can encode.** An NVIDIA or AMD one from the last several
  years. Twitch decides which cards it accepts. Watch Speed on the On air tab the first time. It should stay at 1.00x.
- **If Twitch or the graphics card turns it down**, the stream goes out in one quality
  and the On air tab says why.
- **The app sends Twitch** your processor, memory, Windows version, graphics card and
  driver version, the picture size and the stream key. OBS sends the same. The app sends
  nothing while the setting is off.
- I've only run it on an NVIDIA card in the Windows app. Twitch turned down the built-in
  graphics of an Intel N100, so the Docker version hasn't sent several qualities yet. If
  you have another card or use Docker, please
  [open an issue](https://github.com/luckofthelefty/Rerun247/issues) and say how it went.

## Notes

- The PC or server has to stay on and awake while the stream runs. The Windows app keeps
  the PC from sleeping while the stream is on.
- Encoding 1080p60 is heavy. The app tries your graphics card's encoder first (NVIDIA,
  AMD, Intel) and falls back to the processor. On the processor alone, 720p or 30 frames a
  second is easier on an older PC. To choose one yourself, go to Settings, Stream, Encoder
  (Advanced view).
- Settings and sign-ins are in a data folder (`%APPDATA%\Rerun247` for the Windows app,
  `data` beside the kit or the compose file). Keep it when you update.
- Only stream videos you have the right to stream.

## Help

- [Open an issue](https://github.com/luckofthelefty/Rerun247/issues) for bugs and ideas.
  Don't paste your stream key.
- [Developer notes](docs/DEVELOPMENT.md)

## License

Free to use, all rights reserved. See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
