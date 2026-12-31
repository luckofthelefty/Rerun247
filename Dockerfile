# Rerun 24/7: Node and ffmpeg with Intel hardware encoding in one image, and yt-dlp unless it
# is left out.
FROM node:22-bookworm-slim

# jellyfin-ffmpeg is an ffmpeg build that carries the Intel drivers Quick Sync needs,
# so nothing has to be installed on the machine itself.
#
# yt-dlp fetches videos from the web and is optional. Built with WITH_YTDLP=0 the image has
# neither it nor the python3 that runs it; it can then be added from the Sources tab, which
# keeps a copy that runs by itself in the data folder.
ARG WITH_YTDLP=1
# Version 7 is the ffmpeg the Quick Sync chain has run on for days at a time. Enhanced
# Broadcasting needs version 8, the first that sends several qualities in one stream:
#   docker compose build --build-arg FFMPEG_PACKAGE=jellyfin-ffmpeg8
# pci.ids is the list a graphics chip is named from when Twitch is told about the machine.
ARG FFMPEG_PACKAGE=jellyfin-ffmpeg7
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg tzdata \
 && curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /usr/share/keyrings/jellyfin.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/jellyfin.gpg arch=$(dpkg --print-architecture)] https://repo.jellyfin.org/debian bookworm main" > /etc/apt/sources.list.d/jellyfin.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends "$FFMPEG_PACKAGE" pci.ids \
 && ln -s /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg \
 && if [ "$WITH_YTDLP" = "1" ]; then \
      apt-get install -y --no-install-recommends python3 \
      && curl -fsSL -o /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
      && chmod +x /usr/local/bin/yt-dlp; \
    fi \
 && apt-get purge -y gnupg && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY assets ./assets

# yt-dlp needs a JavaScript runtime for YouTube; Node is already here.
ENV DATA_DIR=/data PORT=8780 YTDLP_ARGS="--js-runtimes node" YTDLP_AUTO_UPDATE=1 NODE_ENV=production
VOLUME /data
EXPOSE 8780
CMD ["node", "src/index.js"]
