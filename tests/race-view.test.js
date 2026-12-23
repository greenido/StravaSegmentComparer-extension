// @vitest-environment jsdom
//
// The ghost race panel in the real popup, with Strava's answers stubbed.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(join(root, name), 'utf8');

const stream = (seconds, speed, extra = {}) => ({
  time: Array.from({ length: seconds + 1 }, (_, i) => i),
  distance: Array.from({ length: seconds + 1 }, (_, i) => i * speed),
  ...extra
});
const flat = (seconds, value) => Array(seconds + 1).fill(value);

const row = (overrides = {}) => ({
  key: 'id:1#0',
  segmentId: '1',
  name: 'Old La Honda',
  link: 'https://www.strava.com/activities/1/segments/11',
  distance: '1.00 km',
  time_1: '1:40',
  time_2: '2:05',
  time_diff: '+0:25',
  time_diff_seconds: 25,
  rate_1: '36.0 km/h',
  rate_2: '28.8 km/h',
  samples_1: { start: 0, end: 100 },
  samples_2: { start: 0, end: 125 },
  ...overrides
});

let asked;
let streams;
let frames;

async function open(matched, saved = {}) {
  const store = {
    athlete1Name: 'Ada Lovelace',
    athlete2Name: 'Grace Hopper',
    comparisonResults: { matched, activityIds: ['1', '2'], ...saved }
  };
  document.body.innerHTML = read('popup.html')
    .match(/<body[^>]*>([\s\S]*)<\/body>/)[1]
    .replace(/<script[\s\S]*?<\/script>/g, '');
  globalThis.chrome = {
    storage: {
      local: {
        get: async keys => Object.fromEntries([].concat(keys).filter(key => key in store).map(key => [key, store[key]])),
        set: async values => Object.assign(store, values),
        remove: async keys => [].concat(keys).forEach(key => delete store[key])
      }
    },
    runtime: { getManifest: () => ({ version: '0' }) },
    tabs: {
      query: async () => [{ id: 7, url: 'https://www.strava.com/dashboard' }],
      sendMessage: async (tabId, request) => {
        if (request.action !== 'fetchActivityStreams') return { ok: true };
        asked.push(request.activityId);
        const data = streams[request.activityId];
        return data ? { ok: true, data } : { ok: false, error: 'Strava returned HTTP 404' };
      }
    }
  };
  // As one script: the page's scripts share their top-level `let`s and
  // `const`s, and separate evals would not.
  (0, eval)(['utils.js', 'extractor.js', 'race.js', 'race-view.js', 'popup.js'].map(read).join('\n'));
  document.dispatchEvent(new Event('DOMContentLoaded'));
  await settle();
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const section = () => document.getElementById('raceSection');
const text = selector => section().querySelector(selector).textContent;

async function race(index = 0) {
  document.querySelectorAll('.race-start')[index].click();
  await settle();
}

function scrubTo(seconds) {
  const scrubber = section().querySelector('.race-scrubber');
  scrubber.value = String(seconds);
  scrubber.dispatchEvent(new Event('input'));
}

/** Run the animation frame that is waiting, `ms` after the race's start. */
function frame(ms) {
  const waiting = frames.splice(0);
  waiting.forEach(({ callback }) => callback(ms));
}

beforeEach(() => {
  asked = [];
  frames = [];
  let id = 0;
  globalThis.requestAnimationFrame = callback => (frames.push({ id: ++id, callback }), id);
  globalThis.cancelAnimationFrame = cancelled => (frames = frames.filter(waiting => waiting.id !== cancelled));
  streams = {
    1: stream(100, 10, { altitude: flat(100, 50), watts: flat(100, 250), heartrate: flat(100, 150) }),
    2: stream(125, 8, { altitude: flat(125, 50) })
  };
});

afterEach(() => {
  delete globalThis.matchMedia;
});

describe('racing one segment', () => {
  it('replays it second by second and ends on the gap in the table', async () => {
    await open([row()]);
    await race();

    expect(asked).toEqual(['1', '2']);
    expect(text('.race-title')).toBe('Old La Honda');
    scrubTo(50);
    expect(text('.race-gap')).toBe('Grace Hopper is 0:10 behind · 100 m back');
    expect([...section().querySelectorAll('.race-reading')].map(n => n.textContent)).toEqual([
      '36.0 km/h · 250 W · 150 bpm',
      '28.8 km/h'
    ]);
    scrubTo(125);
    expect(text('.race-gap')).toBe('Finish: Grace Hopper is 0:25 behind');
    expect(section().textContent).toContain('Second by second, from both recordings');
  });

  it("speaks the table's units", async () => {
    await open([row({ distance: '0.62 mi', rate_1: '22.4 mph', rate_2: '17.9 mph' })]);
    await race();
    scrubTo(50);
    expect(text('.race-gap')).toMatch(/· 3\d\d ft back$/);
    expect(section().querySelector('.race-reading').textContent).toMatch(/ mph/);
  });

  it('plays, pauses and replays', async () => {
    await open([row()]);
    await race();
    const play = section().querySelector('.race-play');
    expect(play.textContent).toBe('Pause');
    // 125 s in at most 30 s of watching.
    expect(section().querySelector('.race-speed').value).toBe('8');

    frame(1000);
    frame(1250);
    expect(Number(section().querySelector('.race-scrubber').value)).toBe(2);

    play.click();
    expect(play.textContent).toBe('Play');
    expect(frames).toHaveLength(0);

    scrubTo(125);
    expect(play.textContent).toBe('Replay');
    play.click();
    expect(text('.race-clock')).toBe('0:00 / 2:05');
  });

  it('waits to be started when less motion is asked for', async () => {
    globalThis.matchMedia = () => ({ matches: true });
    await open([row()]);
    await race();
    expect(section().querySelector('.race-play').textContent).toBe('Play');
    expect(frames).toHaveLength(0);
  });

  it('reads each recording once', async () => {
    await open([row(), row({ name: 'Again', samples_1: { start: 0, end: 100 } })]);
    await race(0);
    await race(1);
    expect(asked).toEqual(['1', '2']);
  });

  it('falls back to average speeds, and says so', async () => {
    streams = { 1: streams[1] };
    await open([row()]);
    await race();
    expect(document.getElementById('status').textContent).toBe('Racing at average speeds: Strava returned HTTP 404');
    expect(section().textContent).toContain('only the gap at the end of a segment is exact');
    expect(section().querySelector('.race-decisive')).toBeNull();
    scrubTo(125);
    expect(text('.race-gap')).toBe('Finish: Grace Hopper is 0:25 behind');
  });

  it('works at average speeds on a comparison saved before positions were', async () => {
    await open([row({ samples_1: undefined, samples_2: undefined })]);
    await race();
    expect(section().textContent).toContain('Average speed within each segment');
    expect(document.querySelector('.race-whole')).toBeNull();
  });

  it('treats a segment name containing markup as text', async () => {
    const hostile = '<img src=x onerror="globalThis.pwned = true">';
    await open([row({ name: hostile })]);
    await race();
    expect(text('.race-title')).toBe(hostile);
    expect(section().querySelector('img')).toBeNull();
  });
});

describe('racing the whole ride', () => {
  it('runs the segments end to end, leaving out ones inside others', async () => {
    streams = { 1: stream(300, 10), 2: stream(375, 8) };
    await open([
      row({ name: 'First' }),
      row({ name: 'Inside first', distance: '0.20 km', time_1: '0:20', time_2: '0:25', samples_1: { start: 10, end: 30 }, samples_2: { start: 13, end: 38 } }),
      row({ name: 'Second', samples_1: { start: 200, end: 300 }, samples_2: { start: 250, end: 375 } })
    ]);
    document.querySelector('.race-whole').click();
    await settle();

    expect(text('.race-title')).toBe('The whole ride: 2 segments, end to end');
    expect(section().querySelectorAll('.race-hill')).toHaveLength(2);
    scrubTo(50);
    expect(text('.race-leg')).toBe('First');
    scrubTo(250);
    expect(text('.race-gap')).toBe('Finish: Grace Hopper is 0:50 behind');
  });
});

describe('when the comparison goes', () => {
  it('stops and closes the race', async () => {
    await open([row()]);
    await race();
    document.getElementById('clearBtn').click();
    await settle();
    expect(section().classList.contains('hidden')).toBe(true);
    expect(frames).toHaveLength(0);
  });

  it('offers no race on three or more activities', async () => {
    await open(
      [{ key: 'k', name: 'Climb', distance: '1.00 km', times: ['1:40', '2:05', '2:00'], seconds: [100, 125, 120], diffs: [null, 25, 20], achievements: [] }],
      { athletes: ['Ada', 'Grace', 'Alan'], activityIds: ['1', '2', '3'] }
    );
    expect(document.querySelectorAll('#segmentsTableBody tr')).toHaveLength(1);
    expect(document.querySelector('.race-start')).toBeNull();
    expect(document.querySelector('.race-whole')).toBeNull();
  });
});
