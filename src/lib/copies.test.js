import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idInName, matchByLength, planCopies } from './copies.js';

const H = 3600;

test('the YouTube id at the end of a file name', () => {
  assert.equal(idInName('Minecraft_Monday_April_20th_ExampleStreamer_VODs_glsyQYVNr1s.mp4'), 'glsyQYVNr1s');
  assert.equal(idInName('Return_of_Obra_Dinn_First_Playthrough_August_3rd_ExampleStreamer_VODs_-tCfAVRlix4_fixed.mp4'), '-tCfAVRlix4');
  assert.equal(idInName('Some stream [B6Rz_oW8HoU].mkv'), 'B6Rz_oW8HoU');
  assert.equal(idInName('_test_fixed.mp4'), '');
  assert.equal(idInName("20261124_new_huge_phas_update!_♡_get_your_new_!plushie_before_they're_gone_♡_!heist.mp4"), '');
  assert.equal(idInName('20261130_ch._4_♡_discounted_gift_subs_♡_!plushie_♡_!heist_♡_!helix__helixpartner.mp4'), '');
});

// The 13 recordings and the 17 YouTube parts of one real playlist, in hours.
const FILES = [9.825, 14.556, 9.861, 11.322, 12.919, 16.008, 14.014, 11.222, 12.369, 16.156, 15.244, 14.761, 10.875];
const PARTS = [8.66, 11.92, 8.26, 10.60, 4.76, 7.54, 10.60, 11.92, 10.65, 11.92, 11.84, 3.38, 10.98, 2.70, 11.52, 2.61, 9.93];

test('whole streams are lined up with the parts YouTube holds of them', () => {
  const groups = matchByLength(FILES.map((h) => ({ duration: h * H })), PARTS.map((h, i) => ({ id: `p${i + 1}`, duration: h * H })));
  assert.deepEqual(groups, [
    ['p1'], ['p2'], ['p3'], ['p4'], ['p5', 'p6'], ['p7'], ['p8'], ['p9'], ['p10'],
    ['p11', 'p12'], ['p13', 'p14'], ['p15', 'p16'], ['p17'],
  ]);
});

test('a stream that was never put up, and a video with no recording, are left over', () => {
  const files = [{ duration: 5 * H }, { duration: 30 * 60 }, { duration: 9 * H }];
  const videos = [{ id: 'a', duration: 4.9 * H }, { id: 'b', duration: 3 * H }, { id: 'c', duration: 8.5 * H }];
  assert.deepEqual(matchByLength(files, videos), [['a'], [], ['c']]);
});

test('videos cannot be longer than the stream they came from', () => {
  assert.deepEqual(matchByLength([{ duration: 2 * H }], [{ id: 'a', duration: 6 * H }]), [[]]);
  assert.deepEqual(matchByLength([], [{ id: 'a', duration: H }]), []);
});

const video = (id, hours, more = {}) => ({ id, duration: hours * H, ...more });

test('a file with a video id in its name stands for that video, and no other file is used', () => {
  const videos = { 'yt:glsyQYVNr1s': video('yt:glsyQYVNr1s', 10), 'yt:ZnHTuAPYBz8': video('yt:ZnHTuAPYBz8', 9) };
  const folder = {
    id: 'f1', playlist: '', skip: ['Tank_Zoomies_lKh6L04w7gU.mp4'],
    files: [
      { file: '/y/Minecraft_Monday_glsyQYVNr1s.mp4', name: 'Minecraft_Monday_glsyQYVNr1s.mp4' },
      { file: '/y/Waterpark_ZnHTuAPYBz8.mp4', name: 'Waterpark_ZnHTuAPYBz8.mp4' },
      { file: '/y/Waterpark_ZnHTuAPYBz8_fixed.mp4', name: 'Waterpark_ZnHTuAPYBz8_fixed.mp4' },
      { file: '/y/Tank_Zoomies_lKh6L04w7gU.mp4', name: 'Tank_Zoomies_lKh6L04w7gU.mp4' },
      { file: '/y/Happy_Birthday_ZteLQdDYIJs.mp4', name: 'Happy_Birthday_ZteLQdDYIJs.mp4' },
    ],
  };
  const plan = planCopies([folder], videos);
  assert.equal(plan.links['yt:glsyQYVNr1s'].file, '/y/Minecraft_Monday_glsyQYVNr1s.mp4');
  assert.equal(plan.links['yt:glsyQYVNr1s'].duration, null); // the same video: its length is YouTube's
  assert.equal(plan.links['yt:ZnHTuAPYBz8'].file, '/y/Waterpark_ZnHTuAPYBz8_fixed.mp4');
  assert.equal(plan.files['/y/Waterpark_ZnHTuAPYBz8.mp4'].why, 'taken');
  assert.equal(plan.files['/y/Tank_Zoomies_lKh6L04w7gU.mp4'].why, 'left out');
  assert.equal(plan.files['/y/Happy_Birthday_ZteLQdDYIJs.mp4'].why, 'no video');
  assert.deepEqual(plan.inside, {});
});

test('a playlist folder: one file for two parts plays once, under the first', () => {
  const videos = { a: video('a', 8), b: video('b', 11.9), c: video('c', 3), d: video('d', 2, { copy: { was: 9 * H } }) };
  const folder = {
    id: 'f2', playlist: 'pl', skip: [],
    files: [
      { file: '/g/1.mp4', name: '1.mp4', duration: 9 * H, pieces: { headBytes: 10 } },
      { file: '/g/2.mp4', name: '2.mp4', duration: 15.5 * H },
      { file: '/g/3.mp4', name: '3.mp4', duration: 9.5 * H },
      { file: '/g/4.mp4', name: '4.mp4' },
    ],
  };
  const plan = planCopies([folder], videos, (id) => (id === 'pl' ? ['a', 'b', 'c', 'd'] : []));
  assert.deepEqual(plan.links.a, { file: '/g/1.mp4', folder: 'f2', pieces: { headBytes: 10 }, duration: 9 * H, covers: [] });
  assert.deepEqual(plan.links.b.covers, ['c']);
  assert.deepEqual(plan.inside, { c: 'b' });
  assert.equal(plan.links.d.file, '/g/3.mp4'); // matched by the length YouTube gave, not the copy's
  assert.equal(plan.files['/g/4.mp4'].why, 'not measured');
  assert.deepEqual(plan.files['/g/2.mp4'], { videos: ['b', 'c'], why: '' });
});
