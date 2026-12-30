import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMANDS, CHAT_DEFAULTS, LEVELS, CUSTOM_VALUES, rankOf, cleanChat, parseCommand, rankOfBadges, mayRun, customLine, nameFrom, parseTime, position, howLong, youtubeId, findVideo, findShow, fit,
  nowLine, nextLine, scheduleLine, whenLine, vodLine, liveLine, commandsLine,
} from './chat-commands.js';

const chat = cleanChat({ on: true });

test('the bot is off until switched on, and every command starts with its own names', () => {
  assert.equal(cleanChat(undefined).on, false);
  assert.equal(CHAT_DEFAULTS.on, false);
  assert.deepEqual(chat.commands.nowplaying, { on: true, names: ['nowplaying', 'np'], cooldown: 120, level: 'everyone' });
  assert.equal(chat.commands.skip.level, 'mod');
  assert.deepEqual(chat.custom, []);
  assert.equal(chat.commands.upnext.cooldown, 120);
  assert.equal(Object.keys(chat.commands).length, COMMANDS.length);
});

test('a name calls one command only, and a command never ends up with none', () => {
  const c = cleanChat({ commands: { nowplaying: { names: '!Now, np  song' }, upnext: { names: ['np', 'next'] }, schedule: { names: ['np'] } } });
  assert.deepEqual(c.commands.nowplaying.names, ['now', 'np', 'song']);
  assert.deepEqual(c.commands.upnext.names, ['next']);
  assert.deepEqual(c.commands.schedule.names, ['schedule']);
  assert.equal(cleanChat({ commands: { skip: { on: false, cooldown: 99999 } } }).commands.skip.on, false);
  assert.equal(cleanChat({ commands: { vod: { cooldown: 99999 } } }).commands.vod.cooldown, 3600);
});

test('a chat line is a command only when it starts with one of the names', () => {
  assert.deepEqual(parseCommand('!np', chat), { id: 'nowplaying', key: 'nowplaying', name: 'np', args: '', set: chat.commands.nowplaying });
  assert.equal(parseCommand('  !NowPlaying  ', chat).id, 'nowplaying');
  const when = parseCommand('!when  fallout   new vegas', chat);
  assert.deepEqual([when.id, when.name, when.args], ['when', 'when', 'fallout new vegas']);
  assert.equal(parseCommand('what is !np', chat), null);
  assert.equal(parseCommand('!npx', chat), null);
  assert.equal(parseCommand('np', chat), null);
});

test('who somebody is comes from their badges, the highest one they carry', () => {
  assert.deepEqual(LEVELS, ['everyone', 'sub', 'vip', 'mod', 'broadcaster']);
  assert.equal(rankOfBadges([{ set_id: 'subscriber' }, { set_id: 'moderator' }]), 3);
  assert.equal(rankOfBadges([{ set_id: 'lead_moderator' }]), 3);
  assert.equal(rankOfBadges([{ set_id: 'broadcaster' }, { set_id: 'subscriber' }]), 4);
  assert.equal(rankOfBadges([{ set_id: 'vip' }, { set_id: 'subscriber' }]), 2);
  assert.equal(rankOfBadges([{ set_id: 'subscriber' }]), 1);
  assert.equal(rankOfBadges([{ set_id: 'founder' }]), 1);
  assert.equal(rankOfBadges([{ set_id: 'premium' }]), 0);
  assert.equal(rankOfBadges(undefined), 0);
  assert.equal(rankOf('vip'), 2);
  assert.equal(rankOf('nonsense'), 0);
});

test('a viewer waits out the cooldown, a moderator does not, and mod commands are not for viewers', () => {
  const t = 1e12;
  const np = chat.commands.nowplaying;
  const skip = chat.commands.skip;
  assert.equal(mayRun({ set: np, rank: 0, nowMs: t }), 'ok');
  assert.equal(mayRun({ set: np, rank: 0, nowMs: t, lastAt: t - 119000 }), 'cooldown');
  assert.equal(mayRun({ set: np, rank: 2, nowMs: t, lastAt: t - 119000 }), 'cooldown');
  assert.equal(mayRun({ set: np, rank: 0, nowMs: t, lastAt: t - 120000 }), 'ok');
  assert.equal(mayRun({ set: np, rank: 3, nowMs: t, lastAt: t - 1000 }), 'ok');
  assert.equal(mayRun({ set: np, rank: 4, nowMs: t, lastAt: t - 1000 }), 'ok');
  assert.equal(mayRun({ set: skip, rank: 0, nowMs: t }), 'level');
  assert.equal(mayRun({ set: skip, rank: 2, nowMs: t }), 'level');
  assert.equal(mayRun({ set: skip, rank: 3, nowMs: t }), 'ok');
  const off = cleanChat({ commands: { skip: { on: false } } });
  assert.equal(mayRun({ set: off.commands.skip, rank: 4, nowMs: t }), 'off');
  assert.equal(mayRun({ set: undefined, rank: 4, nowMs: t }), 'off');
  for (const id of ['skip', 'pause', 'play', 'restart', 'previous', 'rewind', 'ff', 'seek', 'queue', 'tag']) assert.equal(mayRun({ set: chat.commands[id], rank: 2, nowMs: t }), 'level');
});

test('any command can be given to another level', () => {
  const t = 1e12;
  const c = cleanChat({ commands: { skip: { level: 'vip', cooldown: 60 }, vod: { level: 'sub' }, tag: { level: 'broadcaster' }, live: { level: 'owner' } } });
  assert.equal(c.commands.skip.level, 'vip');
  assert.equal(c.commands.live.level, 'everyone');
  assert.equal(mayRun({ set: c.commands.skip, rank: 1, nowMs: t }), 'level');
  assert.equal(mayRun({ set: c.commands.skip, rank: 2, nowMs: t }), 'ok');
  // A VIP is held to the wait a moderator skips.
  assert.equal(mayRun({ set: c.commands.skip, rank: 2, nowMs: t, lastAt: t - 30000 }), 'cooldown');
  assert.equal(mayRun({ set: c.commands.skip, rank: 3, nowMs: t, lastAt: t - 30000 }), 'ok');
  assert.equal(mayRun({ set: c.commands.vod, rank: 0, nowMs: t }), 'level');
  assert.equal(mayRun({ set: c.commands.vod, rank: 1, nowMs: t }), 'ok');
  assert.equal(mayRun({ set: c.commands.tag, rank: 3, nowMs: t }), 'level');
  assert.equal(mayRun({ set: c.commands.tag, rank: 4, nowMs: t }), 'ok');
  assert.equal(commandsLine(c, 0).includes('!vod'), false);
  assert.ok(commandsLine(c, 1).includes('!vod'));
  assert.ok(commandsLine(c, 2).includes('!skip') && !commandsLine(c, 3).includes('!tag') && commandsLine(c, 4).includes('!tag'));
});

test('a command of her own: names, level, wait and what the bot says', () => {
  const c = cleanChat({ custom: [
    { names: '!Hug, cuddle', text: '  {user}   hugs {touser} ', level: 'sub', cooldown: 45 },
    { names: 'np discord', text: 'Join us: https://example.com/discord' },
    { names: 'hug', text: 'A second hug' },
    { names: 'empty', text: '   ' },
    { names: '!!!', text: 'no name' },
    { on: false, names: ['rules'], text: 'Be kind.', level: 'boss', cooldown: -5 },
    'not a command',
  ] });
  assert.deepEqual(c.custom, [
    { on: true, names: ['hug', 'cuddle'], level: 'sub', cooldown: 45, text: '{user} hugs {touser}' },
    // "np" belongs to a built-in command, so it stays there.
    { on: true, names: ['discord'], level: 'everyone', cooldown: 30, text: 'Join us: https://example.com/discord' },
    { on: false, names: ['rules'], level: 'everyone', cooldown: 0, text: 'Be kind.' },
  ]);
  assert.equal(cleanChat({ custom: Array.from({ length: 80 }, (_, i) => ({ names: `c${i}`, text: 'x' })) }).custom.length, 50);
  // Cleaning what was cleaned changes nothing: the page saves the whole list back.
  assert.deepEqual(cleanChat(c).custom, c.custom);

  const hug = parseCommand('!cuddle  @Someone  else', c);
  assert.deepEqual([hug.id, hug.key, hug.name, hug.args], ['custom', 'custom:hug', 'cuddle', '@Someone else']);
  assert.equal(hug.set, c.custom[0]);
  assert.equal(parseCommand('!np', c).id, 'nowplaying');
  const t = 1e12;
  assert.equal(mayRun({ set: hug.set, rank: 0, nowMs: t }), 'level');
  assert.equal(mayRun({ set: hug.set, rank: 1, nowMs: t }), 'ok');
  assert.equal(mayRun({ set: hug.set, rank: 1, nowMs: t, lastAt: t - 44000 }), 'cooldown');
  assert.equal(mayRun({ set: c.custom[2], rank: 4, nowMs: t }), 'off');
  assert.equal(commandsLine(c, 0).endsWith('!commands !discord'), true);
  assert.ok(commandsLine(c, 1).includes('!hug') && !commandsLine(c, 4).includes('!rules'));
});

test('the values in a command of her own', () => {
  const v = { user: 'viewer1', touser: 'someone', title: 'A long night', date: 'Aug 7, 2026', next: '', nexttime: '', vod: 'https://youtu.be/AAAAAAAAAAA', link: '', main: 'https://twitch.tv/examplestreamer', channel: 'examplereruns' };
  assert.equal(customLine('{user} hugs {touser} during {title} ({date})', v), 'viewer1 hugs someone during A long night (Aug 7, 2026)');
  assert.equal(customLine('{USER}: {vod} {main}', v), 'viewer1: https://youtu.be/AAAAAAAAAAA https://twitch.tv/examplestreamer');
  // A value there is nothing for leaves nothing, a word that is not a value stays as typed.
  assert.equal(customLine('Next: {next} {nexttime} {points}', v), 'Next: {points}');
  for (const k of CUSTOM_VALUES) assert.ok(k in v, k);
  // Whatever a viewer's name or words put in, the line is never a command for Twitch or a bot.
  assert.equal(customLine('{touser} is great', { ...v, touser: '/ban' }), 'ban is great');
  assert.equal(customLine('/timeout {user} 600', v), 'timeout viewer1 600');
  assert.equal(customLine('!skip', v), 'skip');
  assert.ok(customLine('x'.repeat(300) + '{title}'.repeat(40), v).length <= 480);
  // Who a command is aimed at is one word of what was typed, as a Twitch name.
  assert.equal(nameFrom('@Some_One and the rest'), 'Some_One');
  assert.equal(nameFrom('/ban someone'), 'ban');
  assert.equal(nameFrom(''), '');
});

test('times are read the ways people type them', () => {
  assert.equal(parseTime('30'), 30);
  assert.equal(parseTime('90s'), 90);
  assert.equal(parseTime('5m'), 300);
  assert.equal(parseTime('1h5m'), 3900);
  assert.equal(parseTime('1:23'), 83);
  assert.equal(parseTime('1:23:00'), 4980);
  assert.equal(parseTime('soon'), null);
  assert.equal(parseTime(''), null);
  assert.equal(position(83), '1:23');
  assert.equal(position(4985), '1:23:05');
  assert.equal(howLong(42 * 60000), '42 min');
  assert.equal(howLong(185 * 60000), '3 h 5 min');
});

test('a video is found by a YouTube link or by words of its title, and never guessed between two', () => {
  const items = [
    { id: 'yt:AAAAAAAAAAA', key: 'AAAAAAAAAAA', title: 'Resident Evil: Dead Aim on Original Hardware' },
    { id: 'yt:BBBBBBBBBBB', key: 'BBBBBBBBBBB', title: "I've Never Played Resident Evil: Survivor Before!" },
    { id: 'yt:CCCCCCCCCCC', key: 'CCCCCCCCCCC', title: 'Fallout New Vegas' },
  ];
  assert.equal(youtubeId('https://www.youtube.com/watch?v=AAAAAAAAAAA&t=30s'), 'AAAAAAAAAAA');
  assert.equal(youtubeId('https://youtu.be/BBBBBBBBBBB'), 'BBBBBBBBBBB');
  assert.equal(youtubeId('https://www.youtube.com/live/CCCCCCCCCCC?si=x'), 'CCCCCCCCCCC');
  assert.deepEqual(findVideo('https://youtu.be/BBBBBBBBBBB', items), { id: 'yt:BBBBBBBBBBB' });
  assert.deepEqual(findVideo('https://youtu.be/ZZZZZZZZZZZ', items), {});
  assert.deepEqual(findVideo('dead aim', items), { id: 'yt:AAAAAAAAAAA' });
  assert.deepEqual(findVideo('FALLOUT new', items), { id: 'yt:CCCCCCCCCCC' });
  const two = findVideo('resident evil', items);
  assert.equal(two.id, undefined);
  assert.equal(two.count, 2);
  assert.deepEqual(findVideo('zelda', items), {});
  assert.deepEqual(findVideo('', items), {});
});

test('a show is found by words of its name, the shortest name that fits', () => {
  const shows = [{ id: 'a', name: 'Fallout New Vegas' }, { id: 'b', name: 'Fallout 4' }, { id: 'c', name: 'Silent Hill 2' }];
  assert.equal(findShow('fallout', shows).id, 'b');
  assert.equal(findShow('new vegas', shows).id, 'a');
  assert.equal(findShow('silent', shows).id, 'c');
  assert.equal(findShow('zelda', shows), null);
});

test('what the bot answers', () => {
  const now = new Date(2026, 11, 29, 20, 0).getTime();
  assert.equal(nowLine({ title: 'A long night', date: '2026-08-07', position: 4985, duration: 9000 }), 'Now playing: A long night, streamed Aug 7, 2026. 1:23:05 into 2:30:00.');
  assert.equal(nowLine(null), 'Nothing is playing right now.');
  // With the video on YouTube it is linked, at the moment that is on, and a long title never costs the link.
  assert.equal(nowLine({ title: 'A long night', date: '2026-08-07', position: 4985, duration: 9000, key: 'AAAAAAAAAAA' }), 'Now playing: A long night, streamed Aug 7, 2026. 1:23:05 into 2:30:00. https://youtu.be/AAAAAAAAAAA?t=4985');
  assert.equal(nowLine({ title: 'A long night', date: '', position: 4985, duration: 9000, key: 'AAAAAAAAAAA', own: true }), 'Now playing: A long night. 1:23:05 into 2:30:00. https://youtu.be/AAAAAAAAAAA');
  const long = nowLine({ title: 'x'.repeat(600), date: '2026-08-07', position: 4985, duration: 9000, key: 'AAAAAAAAAAA' });
  assert.ok(long.length <= 480 && long.endsWith('... https://youtu.be/AAAAAAAAAAA?t=4985'));
  assert.equal(nextLine({ title: 'Fallout New Vegas', startsAt: now + 42 * 60000 }, now, 'EST'), 'Up next: Fallout New Vegas at 8:42 PM EST, in 42 min.');
  assert.equal(nextLine(null, now, 'EST'), 'Nothing is lined up after this yet.');

  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
  const week = [{ startsAt: at(29, 22), name: 'Fallout New Vegas' }, { startsAt: at(30, 8), name: 'My Waterpark Addiction' }];
  assert.equal(scheduleLine(week, now, 'EST', 'https://example.com/reruns/'), 'Still to come today (EST): 10:00 PM Fallout New Vegas. Past streams at random in between. The week: https://example.com/reruns/');
  assert.equal(scheduleLine(week.slice(1), now, 'EST', ''), 'Nothing more is set for today, past streams play at random. Next: My Waterpark Addiction, tomorrow at 8:00 AM EST.');
  assert.ok(scheduleLine([], now, 'EST', '').startsWith('Nothing is on a schedule'));

  assert.equal(whenLine('silent', { name: 'Silent Hill 2' }, { startsAt: at(31, 22) }, now, 'EST'), 'Silent Hill 2 is on Thursday at 10:00 PM EST.');
  assert.equal(whenLine('silent', { name: 'Silent Hill 2' }, null, now, 'EST'), 'Silent Hill 2 has no set time this week. Its streams still come up at random.');
  assert.ok(whenLine('zelda', null, null, now, 'EST').includes('no show called "zelda"'));
  assert.equal(whenLine('', null, null, now, 'EST'), 'Name a show: !when fallout');

  assert.equal(vodLine({ title: 'A long night', key: 'AAAAAAAAAAA', position: 4985 }), 'A long night: https://youtu.be/AAAAAAAAAAA?t=4985');
  // Her own recording's times need not match the upload's, so no time is given.
  assert.equal(vodLine({ title: 'A long night', key: 'AAAAAAAAAAA', position: 4985, own: true }), 'A long night: https://youtu.be/AAAAAAAAAAA');
  assert.equal(vodLine({ title: 'A file', key: '', position: 10 }), 'A file is not on YouTube.');

  assert.equal(liveLine('examplestreamer', { live: true, name: 'ExampleStreamer' }), 'ExampleStreamer is live right now: https://twitch.tv/examplestreamer');
  assert.ok(liveLine('examplestreamer', { live: false }).includes('https://twitch.tv/examplestreamer'));

  assert.equal(commandsLine(chat, 0), 'Commands: !nowplaying !upnext !schedule !when !vod !live !commands');
  assert.equal(commandsLine(chat, 2), commandsLine(chat, 0));
  assert.ok(commandsLine(chat, 3).includes('!skip') && commandsLine(chat, 3).includes('!tag'));
  assert.equal(commandsLine(cleanChat({ commands: { vod: { on: false } } }), 0).includes('!vod'), false);
});

test('an answer never runs past what Twitch takes, and never starts a command of its own', () => {
  assert.equal(fit('x'.repeat(600)).length, 480);
  const long = Array.from({ length: 30 }, (_, i) => ({ startsAt: new Date(2026, 11, 29, 20, i + 1).getTime(), name: `A show with quite a long name number ${i}` }));
  const line = scheduleLine(long, new Date(2026, 11, 29, 20, 0).getTime(), 'EST', 'https://example.com/reruns/');
  assert.ok(line.length <= 480 && line.endsWith('The week: https://example.com/reruns/') && /and \d+ more/.test(line));
  for (const text of [nowLine(null), nextLine(null, 0, ''), scheduleLine([], 0, '', ''), vodLine(null), liveLine('', null), commandsLine(chat, 4)]) assert.ok(!text.startsWith('!'));
});
