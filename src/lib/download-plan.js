// Which download should be running. Pure.
//
// One video is downloaded at a time: the first of the coming videos that is not on disk.
// The list of coming videos changes under a download (Play next, a row moved in Up next, a
// show taken off the schedule), so a download that is no longer the first one needed is
// stopped. What it has fetched stays on disk while the video is still coming, and yt-dlp
// carries on from there when its turn comes.
//   wanted   the ids of the videos that are coming, in the order they are needed
//   can(id)  whether that video still has to be fetched, and may be
//   current  the id that is being downloaded, '' with none
//   paused   downloads are on hold
// Answers { start, stop }: the id to start now ('' for none), and why the running download
// is to be stopped ('' to leave it): paused | sooner (another is needed first) | unwanted.
export function downloadPlan({ wanted = [], can = () => false, current = '', paused = false } = {}) {
  if (paused) return { start: '', stop: current ? 'paused' : '' };
  const first = wanted.find((id) => can(id)) || '';
  if (!current) return { start: first, stop: '' };
  if (first === current) return { start: '', stop: '' };
  // The one that takes its place is started at the next look, once this one has let go.
  return { start: '', stop: wanted.includes(current) ? 'sooner' : 'unwanted' };
}

export const STOP_WHY = {
  paused: 'downloads are paused',
  sooner: 'another video is needed first',
  unwanted: 'it is no longer coming up',
  cleared: 'the downloads were deleted',
  closing: 'the service is stopping',
};
