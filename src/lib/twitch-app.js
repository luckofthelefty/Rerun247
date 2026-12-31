// Which Twitch app a sign-in goes through. Twitch has every program that signs people in
// register an "app" and name its Client ID. Rerun 24/7 has one of its own, so nobody has
// to register anything: they press Connect and type a code at twitch.tv/activate. A person
// who would rather use an app they registered themselves types its Client ID in Settings,
// and that one is used instead.
//
// A Client ID is not a secret: the sign-in is Twitch's device code flow for a Public app,
// which has no secret, and what a sign-in may do is decided by the person on Twitch's own
// page. The app is registered at dev.twitch.tv/console as type Public, with
// http://localhost as its redirect address (it is never used).
//
// The app is "Rerun 24/7" on Twitch, which is the name people see when they approve a
// sign-in. Were this ever empty, every sign-in would need the person's own Client ID.
export const SHARED_CLIENT_ID = 'vz5lotcqanwjghyu637gme845jml0x';

const clean = (v) => String(v || '').trim();

// TWITCH_SHARED_CLIENT_ID stands in for the built-in one (a fork, or a check by hand).
export const sharedClientId = (env = process.env) => clean(env.TWITCH_SHARED_CLIENT_ID) || SHARED_CLIENT_ID;

// The Client ID a new sign-in uses: the person's own when they typed one, else the shared one.
export const clientIdFor = (settings, env = process.env) => clean(settings && settings.twitchClientId) || sharedClientId(env);

// What the page needs to know to word the Twitch card.
export const appInfo = (settings, env = process.env) => ({
  shared: !!sharedClientId(env),
  own: !!clean(settings && settings.twitchClientId),
});
