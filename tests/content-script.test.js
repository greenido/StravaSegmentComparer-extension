// @vitest-environment jsdom
//
// Loads extractor.js and content-script.js as the manifest does, with a stubbed
// chrome API and fetch, and talks to the script through its message listener.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(join(root, name), 'utf8');

let listener;
let requests;

/** A fetch that serves `routes` by path and 404s everything else. */
function stubFetch(routes) {
  requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    requests.push({ path, headers: init.headers || {} });

    const route = routes[path];
    if (!route) return { ok: false, status: 404, url, json: async () => ({}), text: async () => '' };
    if (route.status) return { ok: false, status: route.status, url, json: async () => ({}), text: async () => '' };

    const body = route.text ?? JSON.stringify(route.json);
    return {
      ok: true,
      status: 200,
      url: route.redirectTo || url,
      json: async () => JSON.parse(body),
      text: async () => body
    };
  };
}

const send = request => new Promise(resolve => listener(request, {}, resolve));
const fetchHistory = segmentId => send({ action: 'fetchSegmentHistory', segmentId });

beforeEach(() => {
  globalThis.chrome = { runtime: { onMessage: { addListener: fn => (listener = fn) } } };
  (0, eval)(read('extractor.js'));
  (0, eval)(read('content-script.js'));
});

describe('fetchSegmentHistory', () => {
  const historyPath = '/athlete/segments/42/history';

  it('reads the PR from the effort history without loading the segment page', async () => {
    stubFetch({ [historyPath]: { json: { efforts: [{ elapsed_time: 800 }, { elapsed_time: 754 }] } } });

    expect(await fetchHistory('42')).toEqual({
      ok: true,
      pr: { time: '12:34' },
      recent: [],
      // The same response yields the progression, so the popup needs no
      // second request to draw it.
      times: [{ date: null, seconds: 800 }, { date: null, seconds: 754 }],
      effortCount: 2
    });
    expect(requests.map(r => r.path)).toEqual([historyPath]);
    expect(requests[0].headers['X-Requested-With']).toBe('XMLHttpRequest');
  });

  it('returns your recent activities on the segment along with the PR', async () => {
    stubFetch({
      [historyPath]: {
        json: {
          efforts: [
            { activity_id: 11, activity: { name: 'Tuesday loop' }, start_date_local: '2026-08-04T07:00:00Z', elapsed_time: 800 },
            { activity_id: 12, activity: { name: 'Thursday loop' }, start_date_local: '2026-08-06T07:00:00Z', elapsed_time: 754 }
          ]
        }
      }
    });

    expect(await fetchHistory('42')).toEqual({
      ok: true,
      pr: { time: '12:34' },
      recent: [
        { activityId: '12', name: 'Thursday loop', date: '2026-08-06T07:00:00Z' },
        { activityId: '11', name: 'Tuesday loop', date: '2026-08-04T07:00:00Z' }
      ],
      // Oldest first, the direction the sparkline is drawn in.
      times: [
        { date: '2026-08-04T07:00:00Z', seconds: 800 },
        { date: '2026-08-06T07:00:00Z', seconds: 754 }
      ],
      effortCount: 2
    });
  });

  it('trusts an empty history as "no PR" and does not ask again', async () => {
    stubFetch({ [historyPath]: { json: { efforts: [] } } });

    expect(await fetchHistory('42')).toEqual({ ok: true, pr: null, recent: [], times: [], effortCount: 0 });
    expect(requests).toHaveLength(1);
  });

  it('falls back to the segment page when the history endpoint fails', async () => {
    stubFetch({ '/segments/42': { text: '<div data-testid="personal-record-time">12:34</div>' } });

    // The page gives a PR but not your activities, so `recent` is unknown.
    expect(await fetchHistory('42')).toEqual({
      ok: true,
      pr: { time: '12:34' },
      recent: null,
      times: null,
      effortCount: null,
      historyError: 'Strava returned HTTP 404'
    });
    expect(requests.map(r => r.path)).toEqual([historyPath, '/segments/42']);
  });

  it('falls back when the history comes back in a shape it does not recognise', async () => {
    stubFetch({
      [historyPath]: { json: { results: [] } },
      '/segments/42': { text: '<div data-testid="personal-record-time">12:34</div>' }
    });

    expect(await fetchHistory('42')).toEqual({
      ok: true,
      pr: { time: '12:34' },
      recent: null,
      times: null,
      effortCount: null,
      historyError: 'unrecognised response'
    });
  });

  it('reports a signed-out session rather than a missing PR', async () => {
    const login = { text: '<html>Log in</html>', redirectTo: 'https://www.strava.com/login' };
    stubFetch({ [historyPath]: login, '/segments/42': login });

    const response = await fetchHistory('42');
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/not signed in/);
  });

  it('refuses to fetch anything but a numeric segment id', async () => {
    stubFetch({});

    const response = await fetchHistory('42/../../settings');
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/Refusing/);
    expect(requests).toHaveLength(0);
  });
  it('stops at a rate limit instead of asking the segment page too', async () => {
    // The segment page sits behind the same limiter, so a second request would
    // only be refused as well.
    stubFetch({
      [historyPath]: { status: 429 },
      '/segments/42': { text: '<div data-testid="personal-record-time">12:34</div>' }
    });

    const response = await fetchHistory('42');
    expect(response).toEqual({ ok: false, error: 'Strava is limiting requests (HTTP 429)', rateLimited: true });
    expect(requests.map(r => r.path)).toEqual([historyPath]);
  });

  it('reports a rate limit on the segment page as one too', async () => {
    stubFetch({ '/segments/42': { status: 429 } });

    const response = await fetchHistory('42');
    expect(response.rateLimited).toBe(true);
  });

  it('does not mark other failures as a rate limit', async () => {
    stubFetch({});

    const response = await fetchHistory('42');
    expect(response.ok).toBe(false);
    expect(response).not.toHaveProperty('rateLimited');
  });
});

describe('a request Strava never answers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fetch that hangs until its signal is aborted, as a stalled connection does. */
  const hangingFetch = () => {
    globalThis.fetch = (url, init = {}) =>
      new Promise((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
  };

  it('gives up on an activity after 20 seconds with a reason', async () => {
    vi.useFakeTimers();
    hangingFetch();

    const pending = send({ action: 'fetchActivityData', activityId: '7' });
    await vi.advanceTimersByTimeAsync(20000);

    expect(await pending).toEqual({ ok: false, error: 'Strava did not answer within 20 s' });
  });

  it('times out a body that stops arriving, not only the headers', async () => {
    vi.useFakeTimers();
    globalThis.fetch = async (url, init = {}) => ({
      ok: true,
      status: 200,
      url,
      text: () =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })
    });

    const pending = send({ action: 'fetchActivityData', activityId: '7' });
    await vi.advanceTimersByTimeAsync(20000);

    expect(await pending).toEqual({ ok: false, error: 'Strava did not answer within 20 s' });
  });

  it('leaves no timer running once Strava has answered', async () => {
    vi.useFakeTimers();
    stubFetch({ '/athlete/segments/42/history': { json: { efforts: [{ elapsed_time: 754 }] } } });

    const response = await fetchHistory('42');
    expect(response.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('fetchActivityStreams', () => {
  const path = '/activities/42/streams';
  const fetchStreams = activityId => send({ action: 'fetchActivityStreams', activityId });

  it('asks for what a race draws, and not for where it was', async () => {
    stubFetch({ [path]: { json: { time: [0, 1], distance: [0, 9], heartrate: [120, 121], altitude: [5], extra: [1, 2] } } });
    const asked = [];
    const stubbed = globalThis.fetch;
    globalThis.fetch = (url, init) => (asked.push(url), stubbed(url, init));

    // An array of another length cannot be lined up with time, so it is dropped.
    expect(await fetchStreams('42')).toEqual({
      ok: true,
      data: { time: [0, 1], distance: [0, 9], heartrate: [120, 121] }
    });
    expect(asked[0]).toContain('stream_types[]=watts');
    expect(asked[0]).not.toContain('latlng');
  });

  it('fails when there is no recording, such as a manual entry', async () => {
    stubFetch({ [path]: { json: {} } });
    expect(await fetchStreams('42')).toEqual({ ok: false, error: 'No second-by-second data for this activity' });
  });

  it('passes a rate limit on, and refuses an id that is not one', async () => {
    stubFetch({ [path]: { status: 429 } });
    expect(await fetchStreams('42')).toMatchObject({ ok: false, rateLimited: true });
    expect((await fetchStreams('42/../7')).error).toContain('Refusing to fetch');
  });
});
