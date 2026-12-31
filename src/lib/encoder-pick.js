// The Encoder setting's "Automatic": which encoder a machine gets when nobody chose one.
// Pure. A graphics card's name does not say whether it can encode (an old card, a driver
// that is missing, a card ffmpeg was not built for), so nothing is read off the hardware:
// each encoder is asked for half a second of video, with the settings a real video would
// get, and the first that makes it is used.

export const AUTO = 'auto';
export const SOFTWARE = 'libx264';

export const ENCODER_NAMES = {
  libx264: 'the processor (x264)',
  h264_nvenc: 'NVIDIA graphics card',
  h264_amf: 'AMD graphics card',
  h264_qsv: 'Intel graphics (Quick Sync)',
  h264_vaapi: 'graphics chip (VAAPI)',
};
export const encoderName = (encoder) => ENCODER_NAMES[encoder] || String(encoder || '');

// The order they are tried in: a card of its own before the graphics built into the
// processor, since a PC with both nearly always has the stronger encoder on the card.
// macOS has none of these, so there it is the processor.
export function candidates(platform) {
  if (platform === 'win32') return ['h264_nvenc', 'h264_amf', 'h264_qsv'];
  if (platform === 'linux') return ['h264_nvenc', 'h264_qsv', 'h264_vaapi'];
  return [];
}

// A trial says something about one picture: a card can take 720p and refuse 1080p60.
export const trialKey = (s) => `${s.width}x${s.height}@${s.fps}`;

// The first that worked and has not failed a real video since; else the processor.
//   tried: [{ encoder, ok }] in the order tried; aside: encoders set aside after a trial
export function chosen(tried, aside = new Set()) {
  const hit = (tried || []).find((t) => t.ok && !aside.has(t.encoder));
  return hit ? hit.encoder : SOFTWARE;
}

// What is still to be tried: nothing once one has worked that was not set aside.
export function toTry(order, tried, aside = new Set()) {
  if (chosen(tried, aside) !== SOFTWARE) return [];
  const done = new Set((tried || []).map((t) => t.encoder));
  return order.filter((e) => !done.has(e));
}

// One line for the log, from what ffmpeg wrote when it gave up.
export function whyNot(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(Boolean);
  const line = lines.find((l) => !/^(Error while|Task finished|Terminating|Nothing was written|Could not open encoder|Conversion failed)/i.test(l)) || lines[0] || 'it would not start';
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

// What the log says once the choice is made.
export function pickedLine(tried, encoder) {
  const no = (tried || []).filter((t) => !t.ok).map((t) => encoderName(t.encoder));
  return `encoder: Automatic uses ${encoderName(encoder)}${no.length ? ` (would not start: ${no.join(', ')})` : ''}`;
}
