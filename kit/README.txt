RERUN 24/7
Streams a folder of videos to a Twitch channel 24/7.

It runs in Docker Desktop on your own PC and only reads your videos. The PC has to stay on
and awake while the stream runs.


WHAT YOU NEED

  1. Docker Desktop for Windows (free for personal use):
     https://www.docker.com/products/docker-desktop/
     Install it, start it, and wait until it says "Engine running".

  2. A Twitch channel for the reruns, and its stream key:
     Creator Dashboard, Settings, Stream, Primary Stream key.

  3. A folder with your videos (mp4, mkv, mov, webm, m4v, avi, flv, ts). Folders inside it
     count too. Videos shorter than 10 minutes are left out unless you change that in
     Settings, Rotation.


FIRST START

  1. Unzip this folder somewhere it can stay, such as C:\Rerun247.
  2. Double-click start.bat.
  3. It asks where your videos are. Drag the folder onto the window and press Enter.
  4. The first start takes a few minutes. Then the page opens: http://localhost:8780
  5. Follow "Getting started" on the page: choose the folder, enter the stream key,
     and press Go live. "Set up a schedule" there asks four questions and puts a show
     on at the days and time you pick. Without one the videos play in a random order.

  The page opens in its Basic view, which shows the everyday settings. Advanced, at the
  top right, shows all of them.

To see it before it goes to Twitch: Settings, Twitch server, type the word preview, save,
then press Start the preview. The On air tab gives an address to open in VLC.


EVERY DAY

  The stream keeps running after the window closes, and starts again automatically when
  Docker Desktop starts. To have that happen after a restart of the PC, switch on
  "Start Docker Desktop when you sign in to your computer" in Docker Desktop's settings.

  Keep the PC from going to sleep: Windows Settings, System, Power, Sleep: Never.

  start.bat      starts it, or starts it again after an update
  stop.bat       stops it (the stream ends, settings and schedule are kept)
  save-log.bat   writes rerun247-log.txt, to send along when something is not working


NOTES

  Schedule: every playlist is a folder. A folder inside your videos folder can be added as
  a source of its own on the Videos tab and then be given times on the Schedule tab.
  Whatever is not scheduled plays in a shuffled order.

  Title on Twitch: optional. Settings, Twitch account: type the rerun channel's name,
  press Connect and enter the code Twitch shows, in a browser signed in as that channel.
  Without it the title stays what you set on Twitch.

  Picture quality: Docker on Windows cannot use the graphics card, so the processor does
  the encoding. The On air tab shows whether it keeps up ("Stream and machine"). If it does
  not, choose 720p60 or 1080p30 under Settings, Stream, Picture.

  Twitch ends a broadcast after 48 hours. Rerun 24/7 restarts it automatically before
  that, between two videos when it can.

  On Twitch, once: tick Rerun in the channel's stream info.

  Videos from YouTube or Twitch: optional and not part of this install. The Videos tab has
  a button that adds yt-dlp, the free program that fetches them.

  The page from a phone or another PC at home: open the file .env in Notepad, add a line
  that says LISTEN=0.0.0.0 and run start.bat again. The page is then at
  http://<this PC's name or address>:8780. Set a password on the page first (Settings).

  Another folder of videos: delete the file .env and run start.bat again. It asks again.


UPDATING

  Unzip the new version over this folder (keep the "data" folder and the file .env),
  then run start.bat.


REMOVING

  Run stop.bat, then delete this folder. In Docker Desktop, under Images, "rerun247" can
  be deleted too. Your videos are not touched.
