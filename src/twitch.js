// Twitch: the rerun channel's own sign-in (the title and category) and, when there is one, a
// second account that answers in its chat as the bot. Signing in with a code, reading when
// the broadcast started, reading and writing chat. Documented Helix calls only.
import { readFileSync, writeFileSync, existsSync, unlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { clientIdFor, appInfo } from './lib/twitch-app.js';

// The two addresses can be pointed at a stand-in for a check by hand (scripts/chat-sim.mjs).
const ID = process.env.TWITCH_ID_URL || 'https://id.twitch.tv/oauth2';
const HELIX = process.env.TWITCH_HELIX_URL || 'https://api.twitch.tv/helix';
// Reading chat and writing to it; the channel's own sign-in also sets the title and category.
const CHAT_SCOPES = ['user:read:chat', 'user:write:chat'];
const OWNER_SCOPES = ['channel:manage:broadcast', ...CHAT_SCOPES];

export function createTwitch({ dir, getSettings, log }) {
  const secret = () => process.env.TWITCH_CLIENT_SECRET || '';

  async function form(url, fields) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), redirect: 'error' });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  }

  // One signed-in account, kept in a file of its own.
  function account(name, what, scopeList) {
    const file = join(dir, name);
    const scopes = scopeList.join(' ');
    let auth = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    let pending = null; // { userCode, verifyUrl, expiresAt, error }

    function keep(next) {
      auth = next;
      if (!next) { try { unlinkSync(file); } catch { /* none */ } return; }
      writeFileSync(`${file}.tmp`, JSON.stringify(next));
      renameSync(`${file}.tmp`, file);
    }

    // Sign-in without a web address to come back to: Twitch gives a short code, the person
    // types it at twitch.tv/activate, and this side asks until it has been done.
    async function connect() {
      // Rerun 24/7's own Twitch app, or the person's when they named one (lib/twitch-app.js).
      const id = clientIdFor(getSettings());
      if (!id) throw new Error('Add the Twitch app Client ID in Settings first.');
      const r = await form(`${ID}/device`, { client_id: id, scopes });
      if (!r.ok) throw new Error(r.body.message || `Twitch answered ${r.status}`);
      const mine = { userCode: r.body.user_code, verifyUrl: r.body.verification_uri, expiresAt: Date.now() + r.body.expires_in * 1000, error: '' };
      pending = mine;
      const wait = Math.max(3, r.body.interval || 5) * 1000;
      (async () => {
        while (pending === mine && Date.now() < mine.expiresAt) {
          await new Promise((ok) => setTimeout(ok, wait));
          const t = await form(`${ID}/token`, { client_id: id, ...(secret() ? { client_secret: secret() } : {}), scopes, device_code: r.body.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).catch(() => null);
          if (!t || pending !== mine) continue;
          if (t.ok) {
            const who = await fetch(`${ID}/validate`, { headers: { Authorization: `OAuth ${t.body.access_token}` } }).then((x) => x.json());
            keep({ clientId: id, access: t.body.access_token, refresh: t.body.refresh_token, userId: who.user_id, login: who.login, scopes: who.scopes || [] });
            pending = null;
            log(`Twitch: ${what} signed in as ${who.login}`);
            return;
          }
          if (!/pending/i.test(t.body.message || '')) { mine.error = t.body.message || 'Twitch turned the code down'; return; }
        }
        if (pending === mine) mine.error = 'The code ran out before it was used.';
      })();
      return { userCode: mine.userCode, verifyUrl: mine.verifyUrl };
    }

    let refreshing = null;
    function refresh() {
      if (refreshing) return refreshing;
      refreshing = (async () => {
        const r = await form(`${ID}/token`, { client_id: auth.clientId, ...(secret() ? { client_secret: secret() } : {}), grant_type: 'refresh_token', refresh_token: auth.refresh });
        if (r.ok) {
          keep({ ...auth, access: r.body.access_token, refresh: r.body.refresh_token || auth.refresh, needsLogin: false });
        } else if (r.status === 400 || r.status === 401) {
          keep({ ...auth, access: '', needsLogin: true }); // the sign-in was withdrawn or ran out
          log(`Twitch: the sign-in of ${what} (${auth.login}) is no longer good. Connect it again in Settings.`);
        }
        return r.ok;
      })().finally(() => { refreshing = null; });
      return refreshing;
    }

    const ok = () => !!(auth && auth.access && !auth.needsLogin);

    async function api(method, path, body) {
      if (!ok()) throw new Error('Twitch is not connected');
      const call = () => fetch(`${HELIX}${path}`, {
        method,
        headers: { Authorization: `Bearer ${auth.access}`, 'Client-Id': auth.clientId, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
      });
      let res = await call();
      if (res.status === 401 && (await refresh())) res = await call();
      if (res.status === 204) return {};
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.message || `Twitch answered ${res.status}`);
      return json;
    }

    return {
      connect, api, ok,
      get auth() { return auth; },
      take(next) { pending = null; keep(next); },
      get userId() { return auth ? auth.userId : ''; },
      get login() { return auth ? auth.login : ''; },
      // A sign-in from before the chat bot lacks what chat needs; it has to be made again.
      canChat: () => ok() && CHAT_SCOPES.every((s) => (auth.scopes || []).includes(s)),
      disconnect() { pending = null; keep(null); },
      status: () => ({
        connected: ok(), login: auth ? auth.login : '', needsLogin: !!(auth && auth.needsLogin),
        pending: pending ? { userCode: pending.userCode, verifyUrl: pending.verifyUrl, error: pending.error } : null,
      }),
    };
  }

  const owner = account('twitch.json', 'the rerun channel', OWNER_SCOPES);
  const bot = account('twitch-bot.json', 'the chat bot', CHAT_SCOPES);
  const who = (name) => (name === 'bot' ? bot : owner);

  // ---- which channel ----
  // The channel named in Settings is the channel. With no name it is the account the channel
  // sign-in is for. A channel sign-in for another account than the one named cannot set the
  // title there, and is only used to ask Twitch things.
  const named = () => String(getSettings().twitchChannel || '').toLowerCase();
  const ownerIsChannel = () => owner.ok() && (!named() || owner.login.toLowerCase() === named());
  const channelLogin = () => named() || owner.login;
  // Any sign-in will do to ask Twitch about a channel.
  const reader = () => (owner.ok() ? owner : bot.ok() ? bot : null);

  // The id of a channel known only by name: asked once, kept, asked again every half minute
  // while Twitch has not answered.
  const ids = new Map();   // login -> id, '' for a name Twitch does not know
  let asking = false;
  let asked = { name: '', at: 0 };
  function channelId() {
    if (ownerIsChannel()) return owner.userId;
    const name = named();
    const r = reader();
    if (!name || !r) return '';
    if (ids.has(name)) return ids.get(name);
    if (!asking && (asked.name !== name || Date.now() - asked.at > 30000)) {
      asking = true;
      asked = { name, at: Date.now() };
      r.api('GET', `/users?login=${encodeURIComponent(name)}`)
        .then((d) => {
          const u = (d.data || [])[0];
          ids.set(name, u ? u.id : '');
          if (!u) log(`Twitch has no channel called "${name}". Check the rerun channel's name in Settings.`);
        })
        .catch((e) => log(`Twitch: ${e.message}`))
        .finally(() => { asking = false; });
    }
    return '';
  }
  const unknown = () => !ownerIsChannel() && !!named() && ids.get(named()) === '';

  // Who writes in chat: the bot's account when it is signed in, else the channel itself.
  const speaker = () => (bot.canChat() ? bot : ownerIsChannel() && owner.canChat() ? owner : null);

  const categories = new Map();
  async function categoryId(name) {
    const key = name.trim().toLowerCase();
    if (categories.has(key)) return categories.get(key);
    let found = (await owner.api('GET', `/games?name=${encodeURIComponent(name.trim())}`)).data || [];
    if (!found.length) {
      const search = (await owner.api('GET', `/search/categories?query=${encodeURIComponent(name.trim())}&first=20`)).data || [];
      found = search.filter((c) => c.name.toLowerCase() === key);
    }
    const id = found.length ? found[0].id : '';
    if (id) categories.set(key, id);
    return id;
  }

  // The title and the category in one call: Twitch takes them from the channel's own sign-in
  // and from nobody else. A category Twitch does not know is left as it is and said in the
  // log; the title still goes through.
  async function setChannel({ title, category }) {
    if (!ownerIsChannel()) throw new Error('the rerun channel is not signed in');
    const body = { title };
    const id = category ? await categoryId(category) : '';
    if (id) body.game_id = id;
    else if (category) log(`Twitch has no category called "${category}"; the category was left as it is.`);
    await owner.api('PATCH', `/channels?broadcaster_id=${owner.userId}`, body);
    return { categorySet: !!id };
  }

  // Whether Twitch shows the channel live, and since when.
  async function stream() {
    const r = reader();
    const name = channelLogin();
    if (!r || !name) throw new Error('Twitch is not connected');
    const d = ((await r.api('GET', `/streams?user_login=${encodeURIComponent(name)}`)).data || [])[0];
    return d ? { live: true, startedAt: Date.parse(d.started_at), title: d.title, category: d.game_name, viewers: d.viewer_count } : { live: false };
  }

  // A line in the channel's chat. replyTo is the message it answers.
  // Answers { id } of the line, or throws with what Twitch said.
  async function sendChat(text, replyTo = '') {
    const s = speaker();
    const room = channelId();
    if (!s || !room) throw new Error('no Twitch sign-in can write in chat');
    const r = await s.api('POST', '/chat/messages', { broadcaster_id: room, sender_id: s.userId, message: text, ...(replyTo ? { reply_parent_message_id: replyTo } : {}) });
    const d = (r.data || [])[0] || {};
    if (d.is_sent === false) throw new Error((d.drop_reason && d.drop_reason.message) || 'Twitch did not post the line');
    return { id: d.message_id || '' };
  }

  // A call as whoever writes in chat (listening to chat is asked for as that account).
  async function chatApi(method, path, body) {
    const s = speaker();
    if (!s) throw new Error('no Twitch sign-in can read chat');
    return s.api(method, path, body);
  }

  // Whether another channel is live right now: { live, name }.
  async function userLive(login) {
    const r = reader();
    if (!r) throw new Error('Twitch is not connected');
    const d = ((await r.api('GET', `/streams?user_login=${encodeURIComponent(login)}`)).data || [])[0];
    return d ? { live: true, name: d.user_name || login } : { live: false, name: '' };
  }

  // The channel sign-in turned out to be the bot's account: it becomes the bot's sign-in and
  // the channel's is left empty.
  function ownerToBot() {
    if (!owner.auth) throw new Error('There is no channel sign-in to move.');
    bot.take(owner.auth);
    owner.disconnect();
    log(`Twitch: the sign-in of ${bot.login} is now the chat bot's`);
  }

  return {
    setChannel, stream, sendChat, chatApi, userLive, ownerToBot,
    connect: (name) => who(name).connect(),
    disconnect: (name) => who(name).disconnect(),
    // The channel, and whether Twitch can be asked about it.
    get login() { return channelLogin(); },
    get userId() { return channelId(); },
    get connected() { return !!(reader() && channelLogin()); },
    // The title and category can be set.
    get canTitle() { return ownerIsChannel(); },
    // Chat can be read and written: { userId, login } of who does it, or null.
    get chatAs() { const s = speaker(); return s && channelId() ? { userId: s.userId, login: s.login, isBot: s === bot && bot.userId !== channelId() } : null; },
    status: () => {
      const s = speaker();
      return {
        connected: !!(reader() && channelLogin()),
        login: channelLogin(),
        named: named(),
        unknown: unknown(),
        canTitle: ownerIsChannel(),
        canChat: !!s,
        chatLogin: s ? s.login : '',
        needsLogin: owner.status().needsLogin || bot.status().needsLogin,
        app: appInfo(getSettings()),
        owner: { ...owner.status(), isChannel: ownerIsChannel(), canChat: owner.canChat() },
        bot: { ...bot.status(), canChat: bot.canChat() },
      };
    },
  };
}
