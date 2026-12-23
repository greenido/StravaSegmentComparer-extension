// @vitest-environment jsdom
//
// Loads the real popup.html and popup.js into jsdom with a stubbed chrome API,
// so the wiring and the rendering path are exercised, not just the pure helpers.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(join(root, name), 'utf8');

function stubChrome(overrides = {}) {
  const store = {};
  return {
    storage: {
      local: {
        get: async keys => {
          const result = {};
          [].concat(keys).forEach(key => {
            if (key in store) result[key] = store[key];
          });
          return result;
        },
        set: async values => Object.assign(store, values),
        remove: async keys => [].concat(keys).forEach(key => delete store[key])
      }
    },
    runtime: {
      getManifest: () => JSON.parse(read('manifest.json')),
      connect: () => ({ postMessage: () => {}, onDisconnect: { addListener: () => {} } })
    },
    tabs: {
      query: async () => [],
      create: async () => ({ id: 1 }),
      remove: async () => {},
      sendMessage: async () => ({ ok: true })
    },
    ...overrides
  };
}

async function loadPopup(chromeOverrides) {
  const html = read('popup.html');
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)[1].replace(/<script[\s\S]*?<\/script>/g, '');

  document.body.innerHTML = body;
  globalThis.chrome = stubChrome(chromeOverrides);

  // Indirect eval runs these as classic scripts, matching how the popup loads
  // them, so their function declarations land on the global object.
  (0, eval)(read('utils.js'));
  (0, eval)(read('extractor.js'));
  (0, eval)(read('race.js'));
  (0, eval)(read('race-view.js'));
  (0, eval)(read('popup.js'));

  document.dispatchEvent(new Event('DOMContentLoaded'));
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** A chrome.storage.local stub that starts out holding `store`. */
function storageWith(store) {
  return {
    local: {
      get: async keys => Object.fromEntries([].concat(keys).filter(key => key in store).map(key => [key, store[key]])),
      set: async values => Object.assign(store, values),
      remove: async keys => [].concat(keys).forEach(key => delete store[key])
    }
  };
}

// The popup shows only the core columns by default; suites about the other
// columns turn them all on first, as a user would.
function showEveryColumn() {
  document.getElementById('columnsToggle').click();
}

/**
 * Run `download`, returning the CSV text it handed to the Blob, without the
 * leading byte-order mark (which has a test of its own). `raw` keeps it.
 */
async function capturedCsv(download, { raw = false } = {}) {
  const captured = [];
  globalThis.URL.createObjectURL = () => 'blob:stub';
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.Blob = class {
    constructor(parts) {
      captured.push(parts.join(''));
    }
  };
  HTMLAnchorElement.prototype.click = () => {};

  await download();
  return raw ? captured[0] : captured[0].replace(/^\uFEFF/, '');
}

const row = (overrides = {}) => ({
  key: 'id:1#0',
  segmentId: '1',
  name: 'Old La Honda',
  link: 'https://www.strava.com/activities/1/segments/11',
  time_1: '18:20',
  time_2: '18:05',
  time_diff: '-0:15',
  time_diff_seconds: -15,
  rate_1: '18.5 km/h',
  rate_2: '18.8 km/h',
  rate_diff: '+0.3 km/h',
  rate_diff_value: 0.3,
  rate_positive_is_faster: true,
  ...overrides
});

describe('popup rendering', () => {
  beforeEach(async () => {
    await loadPopup();
  });

  it('renders one table row per matched segment', () => {
    renderComparison({ matched: [row(), row({ name: 'Kings Mountain' })], onlyIn1: [], onlyIn2: [] });

    const rows = document.querySelectorAll('#segmentsTableBody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('a').textContent).toBe('Old La Honda');
    expect(rows[0].querySelector('a').href).toBe('https://www.strava.com/activities/1/segments/11');
  });

  it('treats a segment name containing markup as text', () => {
    // Segment names are attacker-controlled: anyone can name a public segment.
    const hostile = '<img src=x onerror="globalThis.pwned = true">';
    renderComparison({ matched: [row({ name: hostile })], onlyIn1: [], onlyIn2: [] });

    const cell = document.querySelector('#segmentsTableBody tr td');
    expect(cell.textContent).toBe(hostile);
    expect(cell.querySelector('img')).toBeNull();
    expect(globalThis.pwned).toBeUndefined();
  });

  it('refuses to link anywhere other than strava.com', () => {
    renderComparison({
      matched: [row({ link: 'javascript:globalThis.pwned = true' })],
      onlyIn1: [],
      onlyIn2: []
    });

    const cell = document.querySelector('#segmentsTableBody tr td');
    expect(cell.querySelector('a')).toBeNull();
    expect(cell.textContent).toBe('Old La Honda');
  });

  it('shades the time delta by its size in seconds, not by its digits', () => {
    // "-2:05" must shade harder than "-0:45"; parsing the label as a number
    // would rank them the other way round.
    renderComparison({
      matched: [
        row({ time_diff: '-0:45', time_diff_seconds: -45 }),
        row({ time_diff: '-2:05', time_diff_seconds: -125 })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    const alpha = index => {
      const cells = document.querySelectorAll('#segmentsTableBody tr');
      return parseFloat(cells[index].children[3].style.backgroundColor.match(/[\d.]+\)$/)[0]);
    };

    expect(alpha(1)).toBeGreaterThan(alpha(0));
  });

  it('colours a faster time green and a slower time red', () => {
    renderComparison({
      matched: [
        row({ time_diff: '-0:30', time_diff_seconds: -30 }),
        row({ time_diff: '+0:30', time_diff_seconds: 30 })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    const rows = document.querySelectorAll('#segmentsTableBody tr');
    expect(rows[0].children[3].style.backgroundColor).toContain('34, 197, 94');
    expect(rows[1].children[3].style.backgroundColor).toContain('220, 38, 38');
  });

  it('lists segments that only one activity has', () => {
    renderComparison({
      matched: [row()],
      onlyIn1: [{ name: 'Sprint' }],
      onlyIn2: [{ name: 'Descent' }, { name: 'Bridge' }]
    });

    const section = document.getElementById('unmatchedSection');
    expect(section).not.toBeNull();
    expect(section.textContent).toContain('1 segment only in');
    expect(section.textContent).toContain('2 segments only in');
    expect(section.textContent).toContain('Sprint');
    expect(section.textContent).toContain('Descent');
  });

  it('shows the version from the manifest, not one typed into the heading', () => {
    const { version } = JSON.parse(read('manifest.json'));
    expect(document.getElementById('version').textContent).toBe(version);
    expect(document.querySelector('h1').textContent).toContain(version);
  });

  it('omits the unmatched section when every segment paired up', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });
    expect(document.getElementById('unmatchedSection')).toBeNull();
  });

});

describe('the summary strip', () => {
  beforeEach(async () => {
    await loadPopup();
  });

  const named = (name, seconds) =>
    row({ name, time_diff: formatTimeDiff(seconds), time_diff_seconds: seconds });

  it('leads with the net gap and which way it went', () => {
    renderComparison({
      matched: [named('Climb', 90), named('Descent', -30)],
      onlyIn1: [],
      onlyIn2: []
    });

    const summary = document.getElementById('summarySection');
    expect(summary.querySelector('.summary-net').textContent).toBe('+1:00');
    expect(summary.querySelector('.summary-net').className).toContain('summary-net-loss');
    expect(summary.textContent).toContain('slower than');
    expect(summary.textContent).toContain('2 matched segments');
  });

  it('counts the segments won and lost', () => {
    renderComparison({
      matched: [named('A', 10), named('B', -10), named('C', 0)],
      onlyIn1: [],
      onlyIn2: []
    });

    expect(document.querySelector('.summary-counts').textContent).toContain('Faster on 1, slower on 1');
    expect(document.querySelector('.summary-counts').textContent).toContain('level on 1');
  });

  it('names the biggest losses and gains, worst first', () => {
    renderComparison({
      matched: [named('Small', 5), named('Huge', 300), named('Gain', -60)],
      onlyIn1: [],
      onlyIn2: []
    });

    const chips = [...document.querySelectorAll('.summary-chip-name')].map(el => el.textContent);
    expect(chips.slice(0, 2)).toEqual(['Huge', 'Small']);
    expect(chips).toContain('Gain');

    const gainChip = [...document.querySelectorAll('.summary-chip')].find(chip =>
      chip.textContent.startsWith('Gain')
    );
    expect(gainChip.className).toContain('summary-chip-gain');
  });

  it('renders a hostile segment name in the summary as text', () => {
    const hostile = '<img src=x onerror="globalThis.pwnedSummary = true">';
    renderComparison({ matched: [named(hostile, 30)], onlyIn1: [], onlyIn2: [] });

    const chip = document.querySelector('.summary-chip-name');
    expect(chip.textContent).toBe(hostile);
    expect(chip.querySelector('img')).toBeNull();
    expect(globalThis.pwnedSummary).toBeUndefined();
  });

  it('stays empty when nothing is comparable', () => {
    renderComparison({
      matched: [row({ time_diff: 'N/A', time_diff_seconds: null })],
      onlyIn1: [],
      onlyIn2: []
    });

    expect(document.getElementById('summarySection').children).toHaveLength(0);
  });

  it('charts the running total, one bar per comparable segment', () => {
    renderComparison({
      matched: [
        row({ name: 'Run-in', time_diff_seconds: 5 }),
        row({ name: 'The climb', time_diff_seconds: 70 }),
        row({ name: 'Unreadable', time_diff_seconds: null }),
        row({ name: 'Descent', time_diff_seconds: -20 })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    const bars = document.querySelectorAll('.delta-chart .delta-bar');
    expect(bars).toHaveLength(3);
    // Running totals of +5, +1:15, +0:55 — all behind, so all red.
    expect([...bars].every(bar => bar.classList.contains('delta-bar-loss'))).toBe(true);
    expect(bars[1].querySelector('title').textContent).toBe('The climb: +1:15 after this segment');
    expect(document.querySelector('.delta-chart').getAttribute('aria-label')).toContain('ending at +0:55');
  });

  it('draws a segment that puts the rider ahead below the line, in green', () => {
    renderComparison({
      matched: [
        row({ name: 'Sprint', time_diff_seconds: -30 }),
        row({ name: 'Climb', time_diff_seconds: 10 })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    const bars = document.querySelectorAll('.delta-chart .delta-bar');
    // Still ahead overall after the climb (-0:20), so both bars are gains.
    expect([...bars].map(bar => bar.classList.contains('delta-bar-gain'))).toEqual([true, true]);
    // A gain hangs below the zero line: the taller bar starts at the same y.
    expect(Number(bars[0].getAttribute('y'))).toBeCloseTo(Number(bars[1].getAttribute('y')), 1);
  });

  it('skips the chart when a single segment would make it pointless', () => {
    renderComparison({ matched: [row({ time_diff_seconds: 5 })], onlyIn1: [], onlyIn2: [] });
    expect(document.querySelector('.delta-chart')).toBeNull();
  });

  describe('placed by position in the ride', () => {
    const bar = name =>
      [...document.querySelectorAll('.delta-chart .delta-bar')].find(rect => rect.querySelector('title').textContent.startsWith(name));
    const width = rect => Number(rect.getAttribute('width'));

    it("sizes each bar by its segment's stretch of activity 1's ride", () => {
      renderComparison({
        matched: [
          row({ name: 'Long climb', time_diff_seconds: 30, span: { start: 0, end: 600 } }),
          row({ name: 'Sprint', time_diff_seconds: -5, span: { start: 900, end: 1000 } })
        ],
        onlyIn1: [],
        onlyIn2: []
      });

      expect(document.querySelector('.delta-chart').classList.contains('delta-chart-positioned')).toBe(true);
      expect(width(bar('Long climb'))).toBeCloseTo(width(bar('Sprint')) * 6, 0);
      // The stretch between them, with no segment on it, is left empty.
      expect(Number(bar('Sprint').getAttribute('x'))).toBeGreaterThan(
        Number(bar('Long climb').getAttribute('x')) + width(bar('Long climb')) + 50
      );
      expect(document.querySelector('.delta-chart-caption').textContent).toContain(
        "each bar where its segment falls in Activity 1's ride"
      );
    });

    it('lightens a segment that has others inside it', () => {
      renderComparison({
        matched: [
          row({ name: 'Full lap', time_diff_seconds: 30, span: { start: 0, end: 1000 } }),
          row({ name: 'Climb', time_diff_seconds: 10, span: { start: 200, end: 400 } })
        ],
        onlyIn1: [],
        onlyIn2: []
      });

      expect(bar('Full lap').classList.contains('delta-bar-outer')).toBe(true);
      expect(bar('Climb').classList.contains('delta-bar-outer')).toBe(false);
    });

    it('keeps equal slots for a comparison saved without positions', () => {
      renderComparison({
        matched: [row({ name: 'A', time_diff_seconds: 5 }), row({ name: 'B', time_diff_seconds: 5, span: { start: 0, end: 9 } })],
        onlyIn1: [],
        onlyIn2: []
      });

      expect(document.querySelector('.delta-chart').classList.contains('delta-chart-positioned')).toBe(false);
      expect(width(bar('A'))).toBe(width(bar('B')));
      expect(document.querySelector('.delta-chart-caption').textContent).toMatch(/^Running total along the course/);
    });
  });
});

describe('segments inside other segments', () => {
  const compare = async () => {
    await loadPopup();

    const segment = (id, name, time, span) => ({
      segmentId: id,
      occurrence: 0,
      name,
      link: 'https://www.strava.com/activities/1/segments/1',
      time,
      rate: '18.0 km/h',
      span,
      index: Number(id)
    });

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: tabId === 10 ? '1' : '2',
        athleteName: tabId === 10 ? 'Ada' : 'Ada, last spring',
        activityStats: [],
        segments:
          tabId === 10
            ? [
                segment('1', 'Full lap', '20:00', { start: 0, end: 1200 }),
                segment('2', 'The climb', '8:00', { start: 200, end: 680 }),
                segment('3', 'Run home', '5:00', { start: 1300, end: 1600 })
              ]
            : [
                segment('1', 'Full lap', '21:00', null),
                segment('2', 'The climb', '8:30', null),
                segment('3', 'Run home', '5:10', null)
              ]
      }
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  };

  it('names the segment a nested one sits inside', async () => {
    await compare();
    expect(document.querySelector('.segment-nested').textContent).toBe('inside Full lap');
  });

  it('counts everything by default and recounts when the nested ones are left out', async () => {
    await compare();

    // +1:00 on the lap, +0:30 on the climb inside it, +0:10 on the run home.
    expect(document.querySelector('.summary-net').textContent).toBe('+1:40');

    const toggle = document.querySelector('.summary-toggle input');
    expect(document.querySelector('.summary-toggle').textContent).toContain('1 segment inside another');

    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));

    expect(document.querySelector('.summary-net').textContent).toBe('+1:10');
    expect(document.querySelector('.summary-counts').textContent).toContain('1 nested left out');
    expect(document.querySelectorAll('.delta-chart .delta-bar')).toHaveLength(2);
    // The table still shows the whole ride.
    expect(document.querySelectorAll('#segmentsTableBody tr')).toHaveLength(3);
  });

  it('says in the log when Strava gave no positions to work from', async () => {
    await loadPopup();
    chrome.tabs.query = async () => [{ id: 10, url: 'https://www.strava.com/activities/1' }];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: '1',
        athleteName: 'Ada',
        activityStats: [],
        segments: [1, 2].map(i => ({
          segmentId: String(i),
          occurrence: 0,
          name: `Segment ${i}`,
          link: 'https://www.strava.com/activities/1/segments/1',
          time: '5:00',
          rate: '18.0 km/h',
          span: null,
          index: i
        }))
      }
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    expect(document.getElementById('logContent').textContent).toContain('carries no segment positions');
    expect(document.querySelector('.summary-toggle')).toBeNull();
  });
});

describe('reading the table without colour', () => {
  beforeEach(async () => {
    await loadPopup();
    showEveryColumn();
  });

  it('marks every shaded delta with an arrow as well as a tint', () => {
    renderComparison({
      matched: [
        row({
          time_diff: '-0:15',
          time_diff_seconds: -15,
          power_1: '220 W',
          power_2: '245 W',
          power_diff: '+25 W',
          power_diff_value: 25
        })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    const marks = [...document.querySelectorAll('#segmentsTableBody .diff-mark')];
    // Time, time as a percentage, rate and power: faster, faster, faster, more watts.
    expect(marks.map(mark => mark.textContent)).toEqual(['\u25b2', '\u25b2', '\u25b2', '\u25b2']);
    expect(marks.every(mark => mark.title === 'Better')).toBe(true);
    expect(marks[0].getAttribute('aria-label')).toBe('better');
  });

  it('says nothing about a delta of zero or one it could not read', () => {
    renderComparison({
      matched: [row({ time_diff: '0:00', time_diff_seconds: 0, rate_diff: 'N/A', rate_diff_value: null })],
      onlyIn1: [],
      onlyIn2: []
    });

    expect(document.querySelectorAll('#segmentsTableBody .diff-mark')).toHaveLength(0);
  });

  it('leaves the heart-rate delta unmarked, as it is unshaded', () => {
    renderComparison({
      matched: [row({ hr_1: '150 bpm', hr_2: '142 bpm', hr_diff: '-8 bpm', hr_diff_value: -8 })],
      onlyIn1: [],
      onlyIn2: []
    });

    const hrCell = [...document.querySelectorAll('#segmentsTableBody td')].find(
      td => td.firstChild.textContent === '-8 bpm'
    );
    expect(hrCell.querySelector('.diff-mark')).toBeNull();
  });
});

describe('the core columns and the rest', () => {
  const headers = () => [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
  const toggle = () => document.getElementById('columnsToggle');
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const withPower = () => [row({ power_1: '250 W', power_2: '260 W', power_diff: '+10 W', power_diff_value: 10 })];

  let store;

  // A popup opened on a saved comparison, as the user would find it.
  const open = async (matched = withPower(), saved = {}) => {
    store = { comparisonResults: { matched, onlyIn1: [], onlyIn2: [] }, ...saved };
    await loadPopup({ storage: storageWith(store) });
    await settle();
  };

  it('shows the times and the gaps in the popup, and offers the rest', async () => {
    await open();

    expect(headers()).toEqual([
      'Segment Name',
      'Time (Activity 1)',
      'Time (Activity 2)',
      'Time Diff',
      'Time Diff %',
      'Speed Diff'
    ]);
    // Two speeds and three power columns are held back.
    expect(toggle().classList.contains('hidden')).toBe(false);
    expect(toggle().textContent).toBe('Show all columns (+5)');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('counts only the columns this comparison has data for', async () => {
    // No power, heart rate, VAM or PRs: only the two speeds are held back.
    await open([row()]);
    expect(toggle().textContent).toBe('Show all columns (+2)');
  });

  it('shows every column on request, and goes back again', async () => {
    await open();

    toggle().click();
    expect(headers()).toContain('Power Diff');
    expect(headers()).toContain('Speed (Activity 1)');
    expect(toggle().textContent).toBe('Show fewer columns');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');

    toggle().click();
    expect(headers()).not.toContain('Power Diff');
  });

  it('remembers the choice for the next time the popup opens', async () => {
    await open();
    toggle().click();
    await settle();
    expect(store.showAllColumns).toBe(true);
  });

  it('starts with every column when that was the choice last time', async () => {
    await open(withPower(), { showAllColumns: true });
    expect(headers()).toContain('Power Diff');
  });

  it('goes back to course order when the sorted column is put away', async () => {
    await open();
    toggle().click();
    [...document.querySelectorAll('#segmentsTable thead th')].find(th => th.textContent === 'Power Diff').click();
    expect(document.querySelector('th[aria-sort="descending"], th[aria-sort="ascending"]')).not.toBeNull();

    toggle().click();
    expect(document.querySelector('th[aria-sort="descending"], th[aria-sort="ascending"]')).toBeNull();
  });

  it('exports every column with data, whatever the popup is showing', async () => {
    await open();

    const csv = await capturedCsv(() => exportAsCSV());
    const header = csv.split('\n')[0];
    expect(header).toContain('"Power Diff"');
    expect(header).toContain('"Speed (Activity 1)"');
  });
});

describe('opening the comparison in a tab', () => {
  it('opens the same page with the popup size limits lifted', async () => {
    await loadPopup();

    const opened = [];
    chrome.tabs.create = async options => {
      opened.push(options);
      return { id: 99 };
    };
    chrome.runtime.getURL = path => `chrome-extension://abc/${path}`;

    document.getElementById('openTabBtn').click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(opened).toEqual([{ url: 'chrome-extension://abc/popup.html?view=tab' }]);
  });

  it('drops the clamps and its own button when it is the tab', async () => {
    const url = new URL(window.location.href);
    url.search = '?view=tab';
    window.history.replaceState({}, '', url);

    await loadPopup();

    expect(document.body.classList.contains('view-tab')).toBe(true);
    expect(document.getElementById('openTabBtn').classList.contains('hidden')).toBe(true);

    window.history.replaceState({}, '', url.pathname);
  });

  it('always shows every column there, with nothing to toggle', async () => {
    const url = new URL(window.location.href);
    url.search = '?view=tab';
    window.history.replaceState({}, '', url);

    await loadPopup();
    renderComparison({
      matched: [row({ power_1: '250 W', power_2: '260 W', power_diff: '+10 W', power_diff_value: 10 })],
      onlyIn1: [],
      onlyIn2: []
    });

    const headers = [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
    expect(headers).toContain('Power Diff');
    expect(headers).toContain('Speed (Activity 1)');
    expect(document.getElementById('columnsToggle').classList.contains('hidden')).toBe(true);

    window.history.replaceState({}, '', url.pathname);
  });
});

describe('a comparison named in the URL', () => {
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');
  const names = () => [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.children[0].textContent);
  let read;

  const openAt = async (search, store = {}) => {
    const url = new URL(window.location.href);
    url.search = search;
    window.history.replaceState({}, '', url);

    read = [];
    const tabs = ['1', '2', '3'].map((id, k) => ({ id: 10 * (k + 1), url: `https://www.strava.com/activities/${id}` }));
    await loadPopup({
      storage: storageWith(store),
      tabs: {
        ...stubChrome().tabs,
        query: async () => tabs,
        sendMessage: async (tabId, request) => {
          if (request.action === 'ping') return { ok: true };
          const activityId = String(tabId / 10);
          read.push(activityId);
          return {
            ok: true,
            data: {
              activityId,
              athleteName: ['Ada', 'Grace', 'Ken'][tabId / 10 - 1],
              activityStats: [],
              segments: [{ segmentId: '7', occurrence: 0, name: 'Fresh climb', link: 'https://www.strava.com/activities/1/segments/1', time: `5:0${tabId / 10}`, rate: '18.0 km/h', index: 0 }]
            }
          };
        }
      }
    });
    await settle();
  };

  afterEach(() => {
    window.history.replaceState({}, '', new URL(window.location.href).pathname);
  });

  it('compares those activities as it opens, not the saved comparison', async () => {
    await openAt('?view=tab&compare=1,2', {
      comparisonResults: { matched: [row({ name: 'Saved climb' })], onlyIn1: [], onlyIn2: [] }
    });

    expect(read.sort()).toEqual(['1', '2']);
    expect(names()).toEqual(['Fresh climb']);
    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/1');
    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/2');
  });

  it('gives activities past two fields of their own', async () => {
    await openAt('?view=tab&compare=1,2,3');

    expect(document.getElementById('activity3').value).toBe('https://www.strava.com/activities/3');
    expect(read.sort()).toEqual(['1', '2', '3']);
    expect(status().textContent).toContain('ridden in all 3 activities');
  });

  it('says what is missing when the shortcut found only one activity tab', async () => {
    await openAt('?view=tab&compare=1');

    expect(read).toEqual([]);
    expect(status().classList.contains('status-error')).toBe(true);
    expect(status().textContent).toContain('Open two Strava activities in tabs');
    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/1');
  });

  it('refuses ids that are not numbers', async () => {
    await openAt('?view=tab&compare=1,../settings');

    expect(read).toEqual([]);
    expect(status().textContent).toContain('should name 2 to 5 Strava activity ids');
  });
});

describe('the results toolbar', () => {
  it('names each icon-only button, both aloud and in its tooltip', async () => {
    await loadPopup();

    ['copyBtn', 'exportBtn', 'prBtn', 'refreshPrBtn', 'openTabBtn', 'clearBtn'].forEach(id => {
      const button = document.getElementById(id);
      expect(button.textContent.trim()).toBe('');
      expect(button.getAttribute('aria-label')).toBeTruthy();
      expect(button.dataset.tooltip).toBe(button.getAttribute('aria-label'));
    });
  });
});

describe('filtering the table', () => {
  const names = () =>
    [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.children[0].textContent);

  const type = text => {
    const input = document.getElementById('tableSearch');
    input.value = text;
    input.dispatchEvent(new Event('input'));
  };

  // Driven through a real comparison: typing re-renders from the popup's own
  // state, as a header click does.
  beforeEach(async () => {
    await loadPopup();

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: tabId === 10 ? '1' : '2',
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: ['Old La Honda', 'Kings Mountain', 'Old La Honda (west)'].map((name, i) => ({
          segmentId: String(i),
          occurrence: 0,
          name,
          link: 'https://www.strava.com/activities/1/segments/1',
          time: `${5 + i}:00`,
          rate: '18.0 km/h',
          index: i
        }))
      }
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  });

  it('narrows the table to the segments whose name matches', () => {
    type('la honda');
    expect(names()).toEqual(['Old La Honda', 'Old La Honda (west)']);

    type('');
    expect(names()).toHaveLength(3);
  });

  it('says how many of the segments are showing', () => {
    type('kings');
    expect(document.getElementById('filterCount').textContent).toBe('Showing 1 of 3 segments');
    expect(document.getElementById('filterCount').classList.contains('hidden')).toBe(false);

    type('');
    expect(document.getElementById('filterCount').classList.contains('hidden')).toBe(true);
  });

  it('leaves the summary describing the whole ride, not the search', () => {
    const net = document.querySelector('.summary-net').textContent;
    type('kings');

    expect(document.querySelector('.summary-net').textContent).toBe(net);
    expect(document.querySelectorAll('.delta-chart .delta-bar')).toHaveLength(3);
  });

  it('exports what the table is showing', async () => {
    type('kings');

    const csv = await capturedCsv(() => exportAsCSV());
    expect(csv.split('\n')).toHaveLength(2);
    expect(csv).toContain('"Kings Mountain"');
    expect(csv).not.toContain('"Old La Honda"');
  });

  it('starts a fresh comparison unfiltered', async () => {
    type('kings');
    await compareActivities();

    expect(document.getElementById('tableSearch').value).toBe('');
    expect(names()).toHaveLength(3);
  });
});

describe('exporting a CSV', () => {
  const compareSegments = async names => {
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: tabId === 10 ? '1' : '2',
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: names.map((name, i) => ({
          segmentId: String(i),
          occurrence: 0,
          name,
          link: 'https://www.strava.com/activities/1/segments/1',
          time: tabId === 10 ? '5:00' : '5:05',
          rate: '18.0 km/h',
          index: i
        }))
      }
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  };

  beforeEach(async () => {
    await loadPopup();
  });

  it('keeps a segment name that looks like a formula as text', async () => {
    // Anyone can name a public segment, and a spreadsheet runs a cell that
    // starts with =, +, -, @ or a tab, quoted or not.
    const hostile = ['=HYPERLINK("https://example.com","Click")', '+cmd', '-2+3', '@SUM(A1)', '\tTab'];
    await compareSegments([...hostile, 'Old La Honda']);

    const lines = (await capturedCsv(() => exportAsCSV())).split('\n').slice(1);
    const names = lines.map(line => line.match(/^"((?:[^"]|"")*)"/)[1].replace(/""/g, '"'));

    expect(names).toEqual([...hostile.map(name => `'${name}`), 'Old La Honda']);
  });

  it('leaves the signed deltas it formats itself alone', async () => {
    await compareSegments(['Old La Honda']);

    const [, first] = (await capturedCsv(() => exportAsCSV())).split('\n');
    expect(first).toContain('"+0:05"');
    expect(first).not.toContain("'+");
  });

  it('starts with a byte-order mark so Excel reads accented names as UTF-8', async () => {
    await compareSegments(['Côte de Saint-Pierre']);

    const raw = await capturedCsv(() => exportAsCSV(), { raw: true });
    expect(raw.startsWith('\uFEFF"Segment Name"')).toBe(true);
    expect(raw).toContain('"Côte de Saint-Pierre"');
  });
});

describe('sorting by a column header', () => {
  const clickHeader = label => {
    const th = [...document.querySelectorAll('#segmentsTable thead th')].find(el =>
      el.textContent.startsWith(label)
    );
    th.click();
    return th;
  };

  const names = () =>
    [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.children[0].textContent);

  // Driven through the real comparison rather than renderComparison(), because
  // a header click re-renders from the popup's own state.
  beforeEach(async () => {
    await loadPopup();

    const activity = times => ({
      activityId: '1',
      athleteName: 'Ada',
      activityStats: [],
      segments: ['Beta', 'Alpha', 'Gamma'].map((name, i) => ({
        segmentId: String(i),
        occurrence: 0,
        name,
        link: 'https://www.strava.com/activities/1/segments/1',
        time: times[i],
        rate: '18.0 km/h',
        index: i
      }))
    });

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: tabId === 10 ? activity(['5:00', '4:00', '6:00']) : activity(['5:10', '3:30', '7:40'])
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  });

  it('starts in activity 1 page order, which is course order', () => {
    expect(names()).toEqual(['Beta', 'Alpha', 'Gamma']);
  });

  it('sorts biggest loss first on the first click', () => {
    clickHeader('Time Diff');
    expect(names()).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  it('reverses when the same header is clicked again', () => {
    clickHeader('Time Diff');
    clickHeader('Time Diff');
    expect(names()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('marks the sorted column for assistive tech', () => {
    const th = clickHeader('Time Diff');
    const sorted = [...document.querySelectorAll('#segmentsTable thead th')].find(el =>
      el.textContent.startsWith('Time Diff')
    );

    expect(th.getAttribute('role')).toBe('button');
    expect(sorted.getAttribute('aria-sort')).toBe('descending');
    expect(sorted.querySelector('.sort-arrow').textContent).toBe('▼');
  });
});

describe('power columns', () => {
  beforeEach(async () => {
    await loadPopup();
    showEveryColumn();
  });

  it('are hidden when neither activity recorded power', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });

    const headers = [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
    expect(headers.some(h => h.includes('Power'))).toBe(false);
  });

  it('appear as soon as one segment has a power reading', () => {
    renderComparison({
      matched: [row({ power_1: '220 W', power_2: '245 W', power_diff: '+25 W', power_diff_value: 25 })],
      onlyIn1: [],
      onlyIn2: []
    });

    const headers = [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
    expect(headers).toContain('Power Diff');

    const cells = [...document.querySelectorAll('#segmentsTableBody tr td')];
    const diff = cells.find(td => td.firstChild.textContent === '+25 W');
    expect(diff.querySelector('.diff-mark').textContent).toBe('\u25b2');
  });

  it('shows the segment distance under its name', () => {
    renderComparison({ matched: [row({ distance: '5.7 km' })], onlyIn1: [], onlyIn2: [] });

    expect(document.querySelector('.segment-distance').textContent).toBe('5.7 km');
  });

  it('adds the average grade next to the distance', () => {
    renderComparison({ matched: [row({ distance: '0.49 km', grade: 9.68 })], onlyIn1: [], onlyIn2: [] });

    expect(document.querySelector('.segment-distance').textContent).toBe('0.49 km · 9.7%');
  });
});

describe('heart rate, VAM and medals', () => {
  beforeEach(async () => {
    await loadPopup();
    showEveryColumn();
  });

  const headers = () => [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
  const cells = () => [...document.querySelectorAll('#segmentsTableBody tr td')];

  it('shows heart-rate columns only when an activity recorded heart rate', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });
    expect(headers().some(h => h.startsWith('HR'))).toBe(false);

    renderComparison({
      matched: [row({ hr_1: '150 bpm', hr_2: '155 bpm', hr_diff: '+5 bpm', hr_diff_value: 5 })],
      onlyIn1: [],
      onlyIn2: []
    });
    expect(headers()).toContain('HR Diff');
    expect(cells().map(td => td.textContent)).toContain('+5 bpm');
  });

  it('reads the time change against the heart-rate change in a Form column', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });
    expect(headers()).not.toContain('Form');

    renderComparison({
      matched: [
        row({
          hr_1: '150 bpm',
          hr_2: '142 bpm',
          hr_diff: '-8 bpm',
          hr_diff_value: -8,
          // 15 s faster on 8 fewer beats.
          quality: { key: 'fitness', label: 'Fitness', title: 'Faster at a lower heart rate' }
        })
      ],
      onlyIn1: [],
      onlyIn2: []
    });

    expect(headers()).toContain('Form');
    const badge = document.querySelector('.quality');
    expect(badge.textContent).toBe('Fitness');
    expect(badge.classList.contains('quality-fitness')).toBe(true);
    expect(badge.title).toBe('Faster at a lower heart rate');
  });

  it('explains the Form heading rather than telling it to sort', () => {
    renderComparison({
      matched: [row({ hr_1: '150 bpm', hr_diff_value: -8, quality: { key: 'even', label: 'Even', title: 'x' } })],
      onlyIn1: [],
      onlyIn2: []
    });

    const th = [...document.querySelectorAll('#segmentsTable thead th')].find(h => h.textContent === 'Form');
    expect(th.title).toContain('heart rate');
    expect(th.classList.contains('sortable')).toBe(true);
  });

  it('shows VAM columns for climbs, with a faster climb shaded green', () => {
    renderComparison({
      matched: [row({ vam_1: '800 m/h', vam_2: '960 m/h', vam_diff: '+160 m/h', vam_diff_value: 160 })],
      onlyIn1: [],
      onlyIn2: []
    });

    expect(headers()).toContain('VAM Diff');
    const diff = cells().find(td => td.firstChild.textContent === '+160 m/h');
    expect(diff.style.backgroundColor).toContain('34, 197, 94');
    expect(diff.querySelector('.diff-mark').textContent).toBe('\u25b2');
  });

  it("puts Strava's medal next to the effort's time", () => {
    renderComparison({
      matched: [row({ achievement_1: { label: 'PR', description: 'Personal Record' } })],
      onlyIn1: [],
      onlyIn2: []
    });

    const medal = document.querySelector('#segmentsTableBody .medal');
    expect(medal.textContent).toBe('PR');
    expect(medal.title).toBe('Personal Record');
    expect(medal.parentElement).toBe(cells()[1]);
  });

  it('shows the medal from a real comparison, and keeps it out of the exported time', async () => {
    const captured = [];
    globalThis.URL.createObjectURL = () => 'blob:stub';
    globalThis.URL.revokeObjectURL = () => {};
    globalThis.Blob = class {
      constructor(parts) {
        captured.push(parts.join(''));
      }
    };
    HTMLAnchorElement.prototype.click = () => {};

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: tabId === 10 ? '1' : '2',
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: [{
          segmentId: '1',
          name: 'Climb',
          link: 'https://www.strava.com/activities/1/segments/1',
          time: '5:00',
          rate: '18.0 km/h',
          achievement: tabId === 10 ? { sprite: 'icon-at-pr-1', description: 'Personal Record' } : null
        }]
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    expect(document.querySelector('#segmentsTableBody .medal').textContent).toBe('PR');

    exportAsCSV();
    const [, first] = captured[0].split('\n');
    expect(first.split(',')[1]).toBe('"5:00"');
  });

  it('says in the summary that nested segments count more than once', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });
    expect(document.querySelector('.summary-note').textContent).toContain('counts in both');
  });
});

describe('comparing two activities that are already open', () => {
  const runSegments = (athlete, times) => ({
    activityId: athlete === 'Ada' ? '1' : '2',
    athleteName: athlete,
    activityStats: [{ label: 'Distance', value: '10.0 km' }],
    segments: times.map((time, i) => ({
      segmentId: String(100 + i),
      occurrence: 0,
      name: `Mile ${i + 1}`,
      link: `https://www.strava.com/activities/1/segments/${i}`,
      time,
      rate: '5:30 /km',
      index: i
    }))
  });

  let createdTabs;

  beforeEach(async () => {
    await loadPopup();
    createdTabs = 0;

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.create = async () => {
      createdTabs += 1;
      return { id: 99 };
    };
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: tabId === 10 ? runSegments('Ada', ['5:00', '5:10']) : runSegments('Grace', ['5:05', '5:00'])
    });

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';

    await compareActivities();
  });

  it('reads both activities without opening a tab', () => {
    expect(createdTabs).toBe(0);
  });

  it('labels the rate columns Pace and names them after the athletes', () => {
    showEveryColumn();
    const headers = [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);

    expect(headers).toContain('Time (Ada)');
    expect(headers).toContain('Pace (Grace)');
    expect(headers).toContain('Pace Diff');
  });

  it('renders the matched segments with their deltas', () => {
    const rows = document.querySelectorAll('#segmentsTableBody tr');

    expect(rows).toHaveLength(2);
    // The delta, then the arrow that repeats it without relying on colour.
    expect(rows[0].children[3].firstChild.textContent).toBe('+0:05');
    expect(rows[0].children[3].querySelector('.diff-mark').textContent).toBe('\u25bc');
    expect(rows[1].children[3].firstChild.textContent).toBe('-0:10');
    expect(rows[1].children[3].querySelector('.diff-mark').textContent).toBe('\u25b2');
  });

  it('shows the activity stats panels', () => {
    const stats = document.getElementById('activityStatsSection');
    expect(stats).not.toBeNull();
    expect(stats.textContent).toContain('Distance');
  });

  it('exports the visible columns in the visible order', async () => {
    const captured = [];
    globalThis.URL.createObjectURL = () => 'blob:stub';
    globalThis.URL.revokeObjectURL = () => {};
    globalThis.Blob = class {
      constructor(parts) {
        captured.push(parts.join(''));
      }
    };
    HTMLAnchorElement.prototype.click = () => {};

    // Sorting the table sorts the export too, so the CSV matches what was seen.
    [...document.querySelectorAll('#segmentsTable thead th')]
      .find(th => th.textContent.startsWith('Time Diff'))
      .click();
    exportAsCSV();

    const [, first] = captured[0].split('\n');
    expect(first).toContain('"Mile 1"');
  });

  it('keeps the direction arrows out of the CSV', async () => {
    const csv = await capturedCsv(() => exportAsCSV());

    expect(csv).toContain('"+0:05"');
    expect(csv).not.toContain('\u25b2');
    expect(csv).not.toContain('\u25bc');
  });

  it('exports a CSV with the athlete names in the headers', async () => {
    const captured = [];
    globalThis.URL.createObjectURL = () => 'blob:stub';
    globalThis.URL.revokeObjectURL = () => {};
    globalThis.Blob = class {
      constructor(parts) {
        captured.push(parts.join(''));
      }
    };
    HTMLAnchorElement.prototype.click = () => {};

    exportAsCSV();

    const [header, first] = captured[0].split('\n');
    expect(header).toContain('"Pace (Ada)"');
    expect(first).toBe('"Mile 1","5:00","5:05","+0:05","+1.7%","5:30 /km","5:30 /km","0:00 /km"');
  });
});

describe('opening the popup', () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');
  const log = () => document.getElementById('logContent').textContent;
  const withTabs = tabs => ({ tabs: { ...stubChrome().tabs, query: async () => tabs } });

  it('does not report an error just because no activity tab is open', async () => {
    // Nobody asked, and the restored comparison sits right under the banner.
    await loadPopup();
    await settle();

    expect(status().classList.contains('hidden')).toBe(true);
    expect(log()).toContain('Found 0 open Strava activity tabs');
  });

  it('still fills the fields from the open tabs, without a banner', async () => {
    await loadPopup(
      withTabs([
        { id: 10, url: 'https://www.strava.com/activities/1' },
        { id: 20, url: 'https://www.strava.com/activities/2' }
      ])
    );
    await settle();

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/1');
    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/2');
    expect(status().classList.contains('hidden')).toBe(true);
  });

  it('reports it when Auto-Detect is clicked and finds nothing', async () => {
    await loadPopup();
    await settle();

    document.getElementById('autoDetectBtn').click();
    await settle();

    expect(status().classList.contains('status-error')).toBe(true);
    expect(status().textContent).toContain('No open Strava activity tabs found');
  });

  it('reports what it found when Auto-Detect is clicked', async () => {
    await loadPopup(withTabs([{ id: 10, url: 'https://www.strava.com/activities/1' }]));
    await settle();

    document.getElementById('autoDetectBtn').click();
    await settle();

    expect(status().textContent).toContain('Found 1 Strava activity');
  });
});

describe('a restored comparison and the URL fields', () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');
  const tab = id => ({ id, url: `https://www.strava.com/activities/${id}` });

  // A popup opened with a comparison of 1 vs 2 already saved, and `tabs` open.
  const openWith = async (tabs, saved = {}) => {
    const store = {
      athlete1Name: 'Ada',
      athlete2Name: 'Grace',
      comparisonResults: {
        matched: [row()],
        onlyIn1: [],
        onlyIn2: [],
        activityIds: ['1', '2'],
        rateLabel: 'Speed',
        ...saved
      }
    };
    let extracted = 0;
    await loadPopup({
      storage: storageWith(store),
      tabs: {
        ...stubChrome().tabs,
        query: async () => tabs,
        sendMessage: async () => {
          extracted += 1;
          return { ok: true };
        }
      }
    });
    await settle();
    return { extracted: () => extracted };
  };

  it('says so when the fields name other activities than the table', async () => {
    await openWith([tab(3), tab(4)]);

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/3');
    expect(status().classList.contains('hidden')).toBe(false);
    expect(status().textContent).toContain('The table shows your last comparison (Ada vs Grace)');
  });

  it('stays quiet when the open tabs are the comparison on screen', async () => {
    await openWith([tab(1), tab(2)]);
    expect(status().classList.contains('hidden')).toBe(true);
  });

  it('stays quiet about a comparison saved before the ids were', async () => {
    await openWith([tab(3), tab(4)], { activityIds: undefined });
    expect(status().classList.contains('hidden')).toBe(true);
  });

  it('does not redo a different pair than the one on screen when swapping', async () => {
    const popup = await openWith([tab(3), tab(4)]);

    document.getElementById('swapBtn').click();
    await settle();

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/4');
    expect(popup.extracted()).toBe(0);
    expect(document.querySelectorAll('#segmentsTableBody tr')).toHaveLength(1);
  });
});

describe('picking tabs on open', () => {
  it('fills the fields with the tab in view and the one used before it', async () => {
    await loadPopup({
      windows: { getCurrent: async () => ({ id: 7 }) },
      tabs: {
        ...stubChrome().tabs,
        query: async () => [
          { id: 10, windowId: 7, lastAccessed: 100, url: 'https://www.strava.com/activities/10' },
          { id: 20, windowId: 7, lastAccessed: 300, url: 'https://www.strava.com/activities/20' },
          { id: 30, windowId: 7, lastAccessed: 50, active: true, url: 'https://www.strava.com/activities/30' }
        ]
      }
    });
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/20');
    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/30');
  });
});

describe('the status line', () => {
  it('is announced to screen readers', async () => {
    await loadPopup();
    const status = document.getElementById('status');

    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });
});

describe('one run at a time', () => {
  let sent;
  let gate;
  let release;

  // Holds every activity read from here on until released, so a run can be
  // caught mid-way.
  const hold = () => {
    gate = new Promise(resolve => (release = resolve));
  };

  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const actions = action => sent.filter(request => request.action === action).length;
  const runControls = () =>
    ['compareBtn', 'swapBtn', 'prBtn', 'refreshPrBtn', 'myActivitiesBtn', 'clearBtn'].map(id =>
      document.getElementById(id)
    );

  beforeEach(async () => {
    await loadPopup();
    sent = [];
    gate = Promise.resolve();

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async (tabId, request) => {
      sent.push(request);
      if (request.action === 'ping') return { ok: true };
      if (request.action === 'fetchSegmentHistory') return { ok: true, pr: { time: '4:00' } };
      await gate;
      return {
        ok: true,
        data: {
          activityId: String(tabId),
          athleteName: tabId === 10 ? 'Ada' : 'Grace',
          activityStats: [],
          segments: [{ segmentId: '100', occurrence: 0, name: 'Climb', time: tabId === 10 ? '5:00' : '5:10' }]
        }
      };
    };
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
  });

  it('ignores a second comparison started while one is running', async () => {
    hold();
    const first = compareActivities();
    await settle();

    await compareActivities();
    release();
    await first;

    expect(actions('extractSegmentData')).toBe(2);
    expect(document.getElementById('status').textContent).toBe('Successfully compared 1 segments');
  });

  it('ignores a PR lookup started during a comparison', async () => {
    // Earlier, the lookup would have applied PRs to whichever comparison was
    // current when it finished, and saved the mix.
    await compareActivities();

    hold();
    const second = compareActivities();
    await settle();
    await loadPersonalRecords();
    release();
    await second;

    expect(actions('fetchSegmentHistory')).toBe(0);
  });

  it('disables the buttons that start a run, and the suggestions, until it finishes', async () => {
    renderMyActivities([{ activityId: '7', name: 'Hill repeats', date: null, shared: 1 }], 1);
    const suggestion = document.querySelector('#myActivitiesSection .activity-option');

    hold();
    const first = compareActivities();
    await settle();
    expect(runControls().every(button => button.disabled)).toBe(true);
    expect(suggestion.disabled).toBe(true);

    release();
    await first;
    expect(runControls().every(button => !button.disabled)).toBe(true);
    expect(suggestion.disabled).toBe(false);
  });

  it('frees the buttons again when a run fails', async () => {
    chrome.tabs.sendMessage = async () => {
      throw new Error('boom');
    };
    chrome.tabs.create = async () => {
      throw new Error('no tabs either');
    };

    await compareActivities();

    expect(document.getElementById('status').textContent).toContain('Error');
    expect(runControls().every(button => !button.disabled)).toBe(true);
  });
});

describe('the time difference as a percentage', () => {
  beforeEach(async () => {
    await loadPopup();
  });

  const column = () => {
    const ths = [...document.querySelectorAll('#segmentsTable thead th')];
    return ths.findIndex(th => th.textContent.startsWith('Time Diff %'));
  };

  it('sits next to the time difference and says what it means', () => {
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });

    const ths = [...document.querySelectorAll('#segmentsTable thead th')];
    expect(ths[column() - 1].textContent).toMatch(/^Time Diff/);
    expect(ths[column()].title).toContain("share of activity 1's time");
  });

  it('shows the gap relative to the segment, with an arrow and a tint', () => {
    // 18:20 is 1100 s, so 15 s faster is 1.4% faster.
    renderComparison({ matched: [row()], onlyIn1: [], onlyIn2: [] });

    const cell = document.querySelector('#segmentsTableBody tr').children[column()];
    expect(cell.firstChild.textContent).toBe('-1.4%');
    expect(cell.querySelector('.diff-mark').textContent).toBe('▲');
    expect(cell.style.backgroundColor).toContain('34, 197, 94');
  });

  it('works on a comparison saved before the column existed', () => {
    // Nothing new is stored on the row; it is worked out from the times.
    const saved = row();
    expect(saved).not.toHaveProperty('time_pct');
    renderComparison({ matched: [saved], onlyIn1: [], onlyIn2: [] });

    expect(document.querySelector('#segmentsTableBody tr').children[column()].firstChild.textContent).toBe('-1.4%');
  });

  it('sorts the biggest relative loss first on the first click', async () => {
    // Climb loses 30 s of 20 min (2.5%); Sprint loses 10 s of 50 s (20%).
    const segments = times =>
      ['Climb', 'Sprint'].map((name, i) => ({ segmentId: String(100 + i), occurrence: 0, name, time: times[i] }));
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: String(tabId),
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: tabId === 10 ? segments(['20:00', '0:50']) : segments(['20:30', '1:00'])
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    document.querySelectorAll('#segmentsTable thead th')[column()].click();

    const names = [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.firstChild.textContent);
    expect(names).toEqual(['Sprint', 'Climb']);
  });
});

describe('copying the summary', () => {
  let copied;

  const stubClipboard = writeText => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  };
  const copy = async () => {
    document.getElementById('copyBtn').click();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');

  beforeEach(async () => {
    await loadPopup();
    copied = [];
    stubClipboard(async text => {
      copied.push(text);
    });
  });

  it('copies what the summary panel says, as plain text', async () => {
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: String(tabId),
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: [{ segmentId: '100', occurrence: 0, name: 'Old La Honda', time: tabId === 10 ? '18:20' : '18:35' }]
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    await copy();

    expect(copied).toEqual([
      [
        'Grace was 0:15 slower than Ada across 1 matched segment',
        'Faster on 0, slower on 1',
        'Biggest losses: Old La Honda +0:15'
      ].join('\n')
    ]);
    expect(status().textContent).toBe('Summary copied to the clipboard');
  });

  it('says so, and copies nothing, before there is a comparison', async () => {
    await copy();

    expect(copied).toEqual([]);
    expect(status().classList.contains('status-error')).toBe(true);
  });

  it('reports a clipboard that refuses', async () => {
    stubClipboard(async () => {
      throw new Error('Document is not focused.');
    });
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: String(tabId),
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: [{ segmentId: '100', occurrence: 0, name: 'Climb', time: tabId === 10 ? '5:00' : '5:10' }]
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    await copy();

    expect(status().textContent).toBe('Could not copy the summary: Document is not focused.');
  });
});

describe('copying the table as Markdown', () => {
  let copied;

  const copy = async () => {
    document.getElementById('markdownBtn').click();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');

  const compare = async (segments, { extra = false } = {}) => {
    const ids = extra ? [10, 20, 30] : [10, 20];
    chrome.tabs.query = async () => ids.map(id => ({ id, url: `https://www.strava.com/activities/${id / 10}` }));
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: String(tabId / 10),
        athleteName: { 10: 'Ada', 20: 'Grace', 30: 'Ken' }[tabId],
        activityStats: [],
        segments: segments.map(([name, ...times], i) => ({
          segmentId: String(100 + i),
          occurrence: 0,
          name,
          link: 'https://www.strava.com/activities/1/segments/1',
          time: times[tabId / 10 - 1],
          rate: '18.0 km/h',
          index: i
        }))
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    if (extra) document.getElementById('addActivityBtn').click();
    if (extra) document.getElementById('activity3').value = 'https://www.strava.com/activities/3';
    await compareActivities();
  };

  beforeEach(async () => {
    await loadPopup();
    copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => copied.push(text) },
      configurable: true
    });
  });

  it('copies the columns on screen under the summary headline', async () => {
    await compare([['Old La Honda', '18:20', '18:35'], ['Kings Mountain', '10:00', '9:50']]);
    await copy();

    expect(copied[0]).toBe(
      [
        '**Grace was 0:05 slower than Ada across 2 matched segments**',
        '',
        '| Segment Name | Time (Ada) | Time (Grace) | Time Diff | Time Diff % | Speed Diff |',
        '| :--- | ---: | ---: | ---: | ---: | ---: |',
        '| Old La Honda | 18:20 | 18:35 | +0:15 | +1.4% | 0.0 km/h |',
        '| Kings Mountain | 10:00 | 9:50 | -0:10 | -1.7% | 0.0 km/h |'
      ].join('\n')
    );
    expect(status().textContent).toBe('Table copied to the clipboard');
  });

  it('follows the sort, the filter and the columns toggle', async () => {
    await compare([['Old La Honda', '18:20', '18:35'], ['Kings Mountain', '10:00', '9:50'], ['Kings Ridge', '3:00', '3:30']]);
    const search = document.getElementById('tableSearch');
    search.value = 'kings';
    search.dispatchEvent(new Event('input'));
    // Time Diff, slowest first.
    [...document.querySelectorAll('#segmentsTable thead th')].find(th => th.textContent.startsWith('Time Diff')).click();
    document.getElementById('columnsToggle').click();
    await copy();

    const lines = copied[0].split('\n');
    expect(lines[2]).toContain('| Speed (Ada) |');
    expect(lines.slice(4).map(line => line.split(' | ')[0])).toEqual(['| Kings Ridge', '| Kings Mountain']);
  });

  it('keeps a pipe or markup in a segment name from breaking the table', async () => {
    await compare([['Up | Down <b>loop</b>', '5:00', '5:10']]);
    await copy();

    const row = copied[0].split('\n')[4];
    expect(row.startsWith('| Up \\| Down &lt;b&gt;loop&lt;/b&gt; | 5:00 |')).toBe(true);
    // One more cell separator than columns, so the row still lines up.
    expect(row.split(/(?<!\\)\|/).length - 2).toBe(6);
  });

  it('puts the standings above the table for three or more', async () => {
    await compare([['Old La Honda', '18:20', '18:35', '18:00']], { extra: true });
    await copy();

    const lines = copied[0].split('\n');
    expect(lines[0]).toBe('**Across 1 segment ridden by all 3:**');
    expect(lines[2]).toMatch(/^1\. Ken/);
    expect(copied[0]).toContain('| Diff (Grace) |');
  });

  it('says there is nothing to copy before a comparison', async () => {
    await copy();

    expect(copied).toEqual([]);
    expect(status().textContent).toContain('Nothing to copy yet');
  });
});

describe('swapping activity 1 and 2', () => {
  let extracted;

  beforeEach(async () => {
    await loadPopup();
    extracted = 0;
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async (tabId, request) => {
      if (request.action === 'ping') return { ok: true };
      extracted += 1;
      return {
        ok: true,
        data: {
          activityId: String(tabId),
          athleteName: tabId === 10 ? 'Ada' : 'Grace',
          activityStats: [],
          segments: [{ segmentId: '100', occurrence: 0, name: 'Climb', time: tabId === 10 ? '5:00' : '5:10' }]
        }
      };
    };
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
  });

  const swap = async () => {
    document.getElementById('swapBtn').click();
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const headers = () => [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);

  it('swaps the two URLs, and remembers them that way round', async () => {
    await swap();

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/2');
    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/1');
    const saved = await chrome.storage.local.get(['activity1', 'activity2']);
    expect(saved).toEqual({
      activity1: 'https://www.strava.com/activities/2',
      activity2: 'https://www.strava.com/activities/1'
    });
  });

  it('does not fetch anything when there is no comparison on screen', async () => {
    await swap();
    expect(extracted).toBe(0);
  });

  it('redoes a comparison on screen the other way round', async () => {
    await compareActivities();
    expect(headers()).toContain('Time (Ada)');
    expect(document.querySelector('.summary-net').textContent).toBe('+0:10');

    await swap();

    // Activity 1 is now Grace's, so the gap reads the other way.
    expect(headers().indexOf('Time (Grace)')).toBeLessThan(headers().indexOf('Time (Ada)'));
    expect(document.querySelector('.summary-net').textContent).toBe('-0:10');
    expect(extracted).toBe(4);
  });
});

describe('the sections under the table', () => {
  beforeEach(async () => {
    await loadPopup();
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    const segment = (segmentId, name, time) => ({ segmentId, occurrence: 0, name, time, rate: '18.0 km/h' });
    chrome.tabs.sendMessage = async tabId => ({
      ok: true,
      data: {
        activityId: String(tabId),
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [{ label: 'Distance', value: '10.0 km' }],
        segments:
          tabId === 10
            ? [segment('100', 'Climb', '5:00'), segment('101', 'Descent', '2:00'), segment('102', 'Sprint', '0:30')]
            : [segment('100', 'Climb', '5:10'), segment('101', 'Descent', '1:55')]
      }
    });
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  });

  const order = () =>
    [...document.querySelectorAll('#unmatchedSection, #activityStatsSection')].map(section => section.id);

  it('lists the unmatched segments first, then the activity stats', () => {
    expect(order()).toEqual(['unmatchedSection', 'activityStatsSection']);
  });

  it('keeps that order after sorting', () => {
    document.querySelector('#segmentsTable thead th.sortable').click();
    expect(order()).toEqual(['unmatchedSection', 'activityStatsSection']);
  });

  it('keeps that order after filtering', () => {
    const search = document.getElementById('tableSearch');
    search.value = 'climb';
    search.dispatchEvent(new Event('input'));

    expect(order()).toEqual(['unmatchedSection', 'activityStatsSection']);
  });
});

describe('comparing two activities by the same athlete', () => {
  const ride = (activityId, athleteName, time) => ({
    activityId,
    athleteName,
    activityStats: [{ label: 'Distance', value: '10.0 km' }],
    segments: [
      { segmentId: '100', occurrence: 0, name: 'Climb', time, rate: '18.0 km/h' },
      { segmentId: '101', occurrence: 0, name: 'Descent', time: '2:00', rate: '40.0 km/h' }
    ]
  });

  const compare = async (name1, name2) => {
    await loadPopup();
    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.sendMessage = async (tabId, request) =>
      request.action === 'ping'
        ? { ok: true }
        : { ok: true, data: tabId === 10 ? ride('1', name1, '5:00') : ride('2', name2, '5:10') };
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  };

  const headers = () => [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);

  it('tells the two columns apart by activity number, not the shared name', async () => {
    // Two of your own rides is the most common comparison of all.
    await compare('Ada Lovelace', 'Ada Lovelace');

    expect(headers()).toContain('Time (Activity 1)');
    expect(headers()).toContain('Time (Activity 2)');
    expect(headers().join()).not.toContain('Ada Lovelace');
  });

  it('says which activity was slower in the summary', async () => {
    await compare('Ada Lovelace', 'Ada Lovelace');

    expect(document.querySelector('.summary-caption').textContent).toBe(
      'Activity 2 slower than Activity 1 across 2 matched segments'
    );
  });

  it('heads the stats panels and the CSV the same way', async () => {
    await compare('Ada Lovelace', 'Ada Lovelace');

    const panels = [...document.querySelectorAll('#activityStatsSection h3')].map(h => h.textContent);
    expect(panels).toEqual(['Activity 1', 'Activity 2']);

    const csv = await capturedCsv(() => exportAsCSV());
    expect(csv.split('\n')[0]).toContain('"Time (Activity 1)","Time (Activity 2)"');
  });

  it('treats names that differ only in case or spacing as the same athlete', async () => {
    await compare('Ada Lovelace', ' ada  lovelace ');

    expect(headers()).toContain('Time (Activity 1)');
    expect(headers()).toContain('Time (Activity 2)');
  });

  it('keeps the names when the athletes differ', async () => {
    await compare('Ada Lovelace', 'Grace Hopper');

    expect(headers()).toContain('Time (Ada Lovelace)');
    expect(headers()).toContain('Time (Grace Hopper)');
  });
});

describe('comparing two activities when no Strava tab is open', () => {
  let opened;
  let removed;
  let reported;
  let intervals;

  beforeEach(async () => {
    await loadPopup();
    opened = {};
    removed = [];
    reported = [];
    intervals = { started: [], cleared: [] };

    let nextTabId = 40;
    chrome.runtime.connect = ({ name }) => ({
      postMessage: message => reported.push({ name, tabIds: message.tabIds }),
      onDisconnect: { addListener: () => {} }
    });
    chrome.tabs.query = async () => [];
    chrome.tabs.create = async ({ url, active }) => {
      const id = nextTabId++;
      opened[id] = { url, active };
      return { id };
    };
    chrome.tabs.remove = async tabId => {
      removed.push(tabId);
    };
    chrome.tabs.sendMessage = async (tabId, request) => {
      if (request.action === 'ping') return { ok: true };
      const activityId = opened[tabId].url.split('/').pop();
      return {
        ok: true,
        data: {
          activityId,
          athleteName: activityId === '1' ? 'Ada' : 'Grace',
          activityStats: [],
          segments: [{ segmentId: '100', occurrence: 0, name: 'Climb', time: activityId === '1' ? '5:00' : '5:10' }]
        }
      };
    };

    const { setInterval: realSet, clearInterval: realClear } = globalThis;
    globalThis.setInterval = (fn, ms) => {
      const handle = realSet(fn, ms);
      intervals.started.push({ handle, ms });
      return handle;
    };
    globalThis.clearInterval = handle => {
      intervals.cleared.push(handle);
      realClear(handle);
    };

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    try {
      await compareActivities();
    } finally {
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
    }
  });

  it('reads each activity in a background tab, then closes it', () => {
    expect(Object.values(opened).map(tab => tab.url).sort()).toEqual([
      'https://www.strava.com/activities/1',
      'https://www.strava.com/activities/2'
    ]);
    expect(Object.values(opened).every(tab => tab.active === false)).toBe(true);
    expect(removed.sort()).toEqual([40, 41]);
    expect(document.getElementById('status').textContent).toBe('Successfully compared 1 segments');
  });

  it('keeps the service worker told which tabs are open, so they close even if the popup does first', () => {
    expect(reported.every(message => message.name === 'workTabs')).toBe(true);
    // Both were reported while open, and the list was empty again at the end.
    expect(reported.some(message => message.tabIds.includes(40))).toBe(true);
    expect(reported.some(message => message.tabIds.includes(41))).toBe(true);
    expect(reported.at(-1).tabIds).toEqual([]);
  });

  it('keeps the service worker awake only while a tab is open', () => {
    expect(intervals.started).toHaveLength(1);
    expect(intervals.started[0].ms).toBeLessThan(30000);
    expect(intervals.cleared).toEqual([intervals.started[0].handle]);
  });
});

describe('comparing against your personal records', () => {
  let sent;

  const setup = async (prBySegmentId, overrides = {}) => {
    await loadPopup();
    showEveryColumn();
    sent = [];

    chrome.tabs.query = async () => [
      { id: 10, url: 'https://www.strava.com/activities/1' },
      { id: 20, url: 'https://www.strava.com/activities/2' }
    ];
    chrome.tabs.create = async () => {
      throw new Error('should not need a new tab when strava is already open');
    };
    chrome.tabs.sendMessage = async (tabId, request) => {
      sent.push(request);

      if (request.action === 'fetchSegmentHistory') {
        if (overrides.failOn === request.segmentId) throw new Error('network boom');
        if (overrides.rateLimited && overrides.rateLimited.has(request.segmentId)) {
          return { ok: false, error: 'Strava is limiting requests (HTTP 429)', rateLimited: true };
        }
        const time = prBySegmentId[request.segmentId];
        const times = (overrides.historyTimes || {})[request.segmentId] || null;
        return {
          ok: true,
          pr: time ? { time } : null,
          times,
          effortCount: times ? overrides.effortCount || times.length : null,
          historyError: overrides.historyError
        };
      }

      const segments = times => ({
        activityId: '1',
        athleteName: tabId === 10 ? 'Ada' : 'Grace',
        activityStats: [],
        segments: times.map((time, i) => ({
          segmentId: overrides.noIds ? null : overrides.laps ? '100' : String(100 + i),
          occurrence: overrides.laps ? i : 0,
          name: `Climb ${i + 1}`,
          link: 'https://www.strava.com/activities/1/segments/1',
          time,
          rate: '18.0 km/h',
          index: i
        }))
      });

      const times1 = overrides.times1 || ['5:00', '4:00'];
      const times2 = overrides.times2 || ['5:10', '3:50'];
      return { ok: true, data: tabId === 10 ? segments(times1) : segments(times2) };
    };

    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();
  };

  const headers = () =>
    [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);

  it('adds the PR columns and compares activity 1 against them', async () => {
    await setup({ 100: '4:30', 101: '4:10' });
    await loadPersonalRecords();

    expect(headers()).toContain('Your PR');
    expect(headers()).toContain('vs PR (Ada)');

    const first = document.querySelectorAll('#segmentsTableBody tr')[0];
    expect([...first.children].at(-2).textContent).toBe('4:30');
    // Slower than the PR, so the arrow agrees with the red tint.
    expect([...first.children].at(-1).firstChild.textContent).toBe('+0:30');
    expect([...first.children].at(-1).querySelector('.diff-mark').textContent).toBe('\u25bc');
  });

  it('shows a negative diff when the effort was itself a new PR', async () => {
    await setup({ 100: '4:30', 101: '4:10' });
    await loadPersonalRecords();

    // Climb 2 was ridden in 4:00 against a stored PR of 4:10.
    const second = document.querySelectorAll('#segmentsTableBody tr')[1];
    expect([...second.children].at(-1).firstChild.textContent).toBe('-0:10');
    expect([...second.children].at(-1).querySelector('.diff-mark').textContent).toBe('\u25b2');
  });

  it('fetches each segment once and reuses the cache on the next click', async () => {
    await setup({ 100: '4:30', 101: '4:10' });

    await loadPersonalRecords();
    const firstPass = sent.filter(r => r.action === 'fetchSegmentHistory').length;

    await loadPersonalRecords();
    const total = sent.filter(r => r.action === 'fetchSegmentHistory').length;

    expect(firstPass).toBe(2);
    expect(total).toBe(2);
  });

  it('saves what it has read while the run is still going', async () => {
    // The popup dies the instant the user clicks away, taking the run with it.
    // Storing only at the end would throw away half a minute of requests.
    const times = ['5:00', '4:00', '3:00', '2:00', '1:00', '0:50'];
    await setup(
      { 100: '4:30', 101: '4:10', 102: '2:55', 103: '1:58', 104: '0:59', 105: '0:45' },
      { times1: times, times2: times }
    );

    const sizes = [];
    const set = chrome.storage.local.set;
    chrome.storage.local.set = async values => {
      if (values.segmentHistoryCache) sizes.push(Object.keys(values.segmentHistoryCache).length);
      return set(values);
    };

    await loadPersonalRecords();

    // Written at the flush boundary, not once at the end.
    expect(sizes[0]).toBe(5);
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.at(-1)).toBe(6);
  });

  it('keeps going when one segment fails, and does not retry it straight away', async () => {
    await setup({ 100: '4:30', 101: '4:10' }, { failOn: '101' });
    await loadPersonalRecords();

    const rows = document.querySelectorAll('#segmentsTableBody tr');
    expect([...rows[0].children].at(-2).textContent).toBe('4:30');
    expect([...rows[1].children].at(-2).textContent).toBe('N/A');

    await loadPersonalRecords();
    expect(sent.filter(r => r.action === 'fetchSegmentHistory').length).toBe(2);
  });

  describe('refreshing', () => {
    const historyRequests = () => sent.filter(r => r.action === 'fetchSegmentHistory').length;
    const prCell = index => [...document.querySelectorAll('#segmentsTableBody tr')[index].children].at(-2).textContent;

    it('reads every segment from Strava again, skipping the cache', async () => {
      const prs = { 100: '4:30', 101: '4:10' };
      await setup(prs);
      await loadPersonalRecords();
      expect(prCell(0)).toBe('4:30');

      // A PR set since the last lookup is not in the cached copy.
      prs[100] = '4:20';
      await loadPersonalRecords();
      expect(prCell(0)).toBe('4:30');

      await refreshPersonalRecords();

      expect(historyRequests()).toBe(4);
      expect(prCell(0)).toBe('4:20');
    });

    it('is what the Refresh my PRs button does', async () => {
      await setup({ 100: '4:30', 101: '4:10' });
      await loadPersonalRecords();

      document.getElementById('refreshPrBtn').click();
      // Requests are spaced out, so this takes real time.
      const status = () => document.getElementById('status').textContent;
      for (let i = 0; i < 60 && !(historyRequests() === 4 && status().startsWith('Found')); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      expect(historyRequests()).toBe(4);
      expect(document.getElementById('status').textContent).toBe('Found your PR for 2 of 2 segments');
    });

    it('keeps the copy it had for a segment that fails to refresh', async () => {
      const prs = { 100: '4:30', 101: '4:10' };
      await setup(prs);
      await loadPersonalRecords();

      // Strava refuses one segment this time round.
      prs[100] = '4:20';
      const send = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = async (tabId, request) => {
        if (request.action === 'fetchSegmentHistory' && request.segmentId === '101') throw new Error('network boom');
        return send(tabId, request);
      };
      await refreshPersonalRecords();

      expect(prCell(0)).toBe('4:20');
      // N/A would be a step backwards from the PR already known.
      expect(prCell(1)).toBe('4:10');
    });
  });

  describe('as time passes', () => {
    const realNow = Date.now;
    let now;

    beforeEach(() => {
      now = realNow();
      Date.now = () => now;
    });
    afterEach(() => {
      Date.now = realNow;
    });

    const historyRequests = () => sent.filter(r => r.action === 'fetchSegmentHistory').map(r => r.segmentId);

    it('retries a failed segment after ten minutes, not a day', async () => {
      // A rate limit or a network blip is gone in minutes; N/A for a day is not.
      await setup({ 100: '4:30', 101: '4:10' }, { failOn: '101' });
      await loadPersonalRecords();

      now += 11 * 60 * 1000;
      await loadPersonalRecords();

      // Only the failed one is asked for again.
      expect(historyRequests()).toEqual(['100', '101', '101']);
    });

    it('retries soon when only the segment page could be read', async () => {
      // The PR is there, but the history behind it (and "My Activities") is not.
      await setup({ 100: '4:30', 101: '4:10' }, { historyError: 'Strava returned HTTP 429' });
      await loadPersonalRecords();

      now += 11 * 60 * 1000;
      await loadPersonalRecords();

      expect(historyRequests()).toHaveLength(4);
    });

    it('keeps a segment that was read properly for a day', async () => {
      await setup({ 100: '4:30', 101: '4:10' });
      await loadPersonalRecords();

      now += 23 * 60 * 60 * 1000;
      await loadPersonalRecords();
      expect(historyRequests()).toHaveLength(2);

      now += 2 * 60 * 60 * 1000;
      await loadPersonalRecords();
      expect(historyRequests()).toHaveLength(4);
    });
  });

  it('asks for a fresh comparison, rather than fetching, when no segment has an id', async () => {
    // What a comparison saved by 2.6 looks like: it could not read segment ids.
    await setup({ 100: '4:30' }, { noIds: true });
    await loadPersonalRecords();

    expect(sent.filter(r => r.action === 'fetchSegmentHistory')).toHaveLength(0);
    expect(document.getElementById('status').textContent).toContain('click "Compare Activities" again');
  });

  it('counts segments, not laps, when reporting how many PRs it found', async () => {
    // Two laps of one segment are two rows but one PR.
    await setup({ 100: '3:45' }, { laps: true });
    await loadPersonalRecords();

    expect(document.getElementById('status').textContent).toBe('Found your PR for 1 of 1 segments');
  });

  it('draws your history on the segment, from the same lookup as the PR', async () => {
    const history = {
      100: [{ date: '2026-01-01T07:00:00Z', seconds: 290 }, { date: '2026-02-01T07:00:00Z', seconds: 300 }],
      101: [{ date: '2026-01-01T07:00:00Z', seconds: 250 }, { date: '2026-02-01T07:00:00Z', seconds: 240 }]
    };
    await setup({ 100: '4:30', 101: '4:10' }, { historyTimes: history });
    await loadPersonalRecords();

    expect(headers()).toContain('Your history');

    const first = document.querySelectorAll('#segmentsTableBody tr')[0];
    const cell = [...first.children].at(-1);
    // Activity 1 rode 5:00 (300 s), which one earlier effort of 4:50 beat.
    expect(cell.querySelector('.history-rank').textContent).toBe('2nd of 2');
    expect(cell.querySelector('polyline.spark-line').getAttribute('points').split(' ')).toHaveLength(2);
    expect(cell.title).toContain('Best: 4:50');

    // No extra requests: the history rides along with the PR lookup.
    expect(sent.filter(r => r.action === 'fetchSegmentHistory')).toHaveLength(2);
  });

  it('marks your fastest effort on the sparkline, however the times run', async () => {
    const rising = [{ seconds: 300 }, { seconds: 280 }, { seconds: 310 }];
    await setup({ 100: '4:30' }, { historyTimes: { 100: rising } });
    await loadPersonalRecords();

    const dot = document.querySelector('#segmentsTableBody tr circle.spark-best');
    // Fastest is the middle point of three: half way across, at the top.
    expect(Number(dot.getAttribute('cx'))).toBeCloseTo(35, 0);
    expect(Number(dot.getAttribute('cy'))).toBeCloseTo(2, 0);
  });

  it('exports the rank, not the drawing', async () => {
    const history = { 100: [{ seconds: 290 }, { seconds: 300 }] };
    await setup({ 100: '4:30' }, { historyTimes: history });
    await loadPersonalRecords();

    const csv = await capturedCsv(() => exportAsCSV());
    expect(csv.split('\n')[0]).toContain('"Your history"');
    expect(csv).toContain('"2nd of 2"');
    expect(csv).not.toContain('svg');
  });

  it('keeps the column hidden when Strava exposed no effort history', async () => {
    await setup({ 100: '4:30', 101: '4:10' });
    await loadPersonalRecords();

    expect(headers()).not.toContain('Your history');
  });

  it('logs once, with the reason, when PRs had to come from segment pages', async () => {
    await setup({ 100: '4:30', 101: '4:10' }, { historyError: 'Strava returned HTTP 403' });
    await loadPersonalRecords();

    const lines = [...document.querySelectorAll('#logContent .log-entry')]
      .map(el => el.textContent)
      .filter(text => text.includes('Effort history unavailable'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('2 segment(s) (Strava returned HTTP 403)');
  });

  it('leaves the table alone when Strava exposes no PR at all', async () => {
    await setup({});
    await loadPersonalRecords();

    expect(headers()).not.toContain('Your PR');
    expect(document.getElementById('status').textContent).toContain('No personal records found');
  });

  describe('when Strava limits requests', () => {
    const historyRequests = () => sent.filter(r => r.action === 'fetchSegmentHistory').map(r => r.segmentId);
    const status = () => document.getElementById('status');
    const six = ['5:00', '4:00', '3:00', '2:00', '1:00', '6:00'];

    it('stops asking after the first 429 rather than going through every segment', async () => {
      const rateLimited = new Set(['100']);
      await setup({}, { times1: six, times2: six, rateLimited });
      await loadPersonalRecords();

      // The three already in flight finish; nothing after them is sent.
      expect(historyRequests()).toEqual(['100', '101', '102']);
    });

    it('says so, instead of suggesting you are signed out', async () => {
      await setup({}, { times1: six, times2: six, rateLimited: new Set(['100']) });
      await loadPersonalRecords();

      expect(status().classList.contains('status-error')).toBe(true);
      expect(status().textContent).toContain('Strava is limiting requests');
      expect(status().textContent).not.toContain('signed in');
      const log = document.getElementById('logContent').textContent;
      expect(log).toContain('lookup stopped early');
      // One line for the limit, not one per segment.
      expect(log).not.toContain('Segment 100:');
    });

    it('keeps what it read, and asks for the rest on the next click', async () => {
      const rateLimited = new Set(['100']);
      await setup({ 101: '3:50' }, { times1: six, times2: six, rateLimited });
      await loadPersonalRecords();
      expect(status().textContent).toContain('Found your PR for 1 of 6 segments');

      // Minutes later the limit has lifted. The refused segment is not cached
      // as a miss, so it is asked for again along with those never sent.
      rateLimited.clear();
      sent = [];
      await loadPersonalRecords();

      expect(historyRequests()).toEqual(['100', '103', '104', '105']);
      expect(status().classList.contains('status-success')).toBe(true);
    });
  });
});

describe('finding your other activities on these segments', () => {
  let sent;

  const ride = (activityId, name, date) => ({ activityId, name, date });
  // Activity 1 has segments 100-102. Your history on them mentions activity 7
  // on all three, 8 on two, 9 on one — and activity 1 itself.
  const recentBySegment = {
    100: [ride('7', 'Hill repeats', '2026-09-01T07:00:00Z'), ride('8', 'Easy spin', '2026-08-20T07:00:00Z'), ride('1', 'This one', '2026-09-10T07:00:00Z')],
    101: [ride('7', 'Hill repeats', '2026-09-01T07:00:00Z'), ride('9', 'Club ride', '2026-09-05T07:00:00Z')],
    102: [ride('7', 'Hill repeats', '2026-09-01T07:00:00Z'), ride('8', 'Easy spin', '2026-08-20T07:00:00Z')]
  };

  const efforts = (activityId, seconds) =>
    ['100', '101', '102'].map((segmentId, i) => ({
      id: `${activityId}00${i}`,
      segment_id: Number(segmentId),
      name: `Climb ${i + 1}`,
      elapsed_time_raw: seconds[i],
      avg_speed: '18.0 km/h'
    }));

  // A fetched activity page: Strava's efforts data and no table, like a run.
  const activityHtml = (activityId, seconds) =>
    `<title>Ride | Strava</title><script>pageView.segmentEfforts().reset(${JSON.stringify({
      efforts: efforts(activityId, seconds)
    })}, { parse: true });</script>`;

  const stub = ({ recent = recentBySegment, tabs, rateLimited = [] } = {}) => {
    sent = [];
    chrome.tabs.query = async () => tabs || [{ id: 10, url: 'https://www.strava.com/activities/1' }];
    chrome.tabs.create = async () => {
      throw new Error('no new tabs expected');
    };
    chrome.tabs.sendMessage = async (tabId, request) => {
      sent.push({ tabId, ...request });
      if (tabId === 30) throw new Error('Could not establish connection. Receiving end does not exist.');
      if (request.action === 'ping') return { ok: true };
      if (request.action === 'fetchSegmentHistory') {
        if (rateLimited.includes(request.segmentId)) {
          return { ok: false, error: 'Strava is limiting requests (HTTP 429)', rateLimited: true };
        }
        return { ok: true, pr: { time: '4:00' }, recent: recent[request.segmentId] || [] };
      }
      if (request.action === 'fetchActivityData') {
        const doc = new DOMParser().parseFromString(activityHtml(request.activityId, [290, 350, 410]), 'text/html');
        return { ok: true, data: extractActivityData(doc, `https://www.strava.com/activities/${request.activityId}`) };
      }
      const doc = new DOMParser().parseFromString(activityHtml('1', [300, 360, 420]), 'text/html');
      return { ok: true, data: extractActivityData(doc, 'https://www.strava.com/activities/1') };
    };
  };

  const options = () => [...document.querySelectorAll('#myActivitiesSection .activity-option')];
  const until = async condition => {
    for (let i = 0; i < 50 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 0));
  };

  beforeEach(async () => {
    await loadPopup();
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = '';
  });

  it('says Strava is limiting requests rather than that it found nothing', async () => {
    stub({ rateLimited: ['100', '101', '102'] });
    await findMyActivities();

    const status = document.getElementById('status');
    expect(status.classList.contains('status-error')).toBe(true);
    expect(status.textContent).toContain('Strava is limiting requests');
    expect(status.textContent).not.toContain('Could not read your effort history');
  });

  it('lists them, most shared segments first, never the activity itself', async () => {
    stub();
    await findMyActivities();

    const texts = options().map(option => option.textContent);
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain('Hill repeats');
    expect(texts[0]).toContain('3 of 3 segments');
    expect(texts[1]).toContain('Easy spin');
    expect(texts[2]).toContain('Club ride');
    expect(texts.join()).not.toContain('This one');
  });

  it('fills activity 2 and compares when you pick one', async () => {
    stub();
    await findMyActivities();

    options()[0].click();
    await until(() => document.getElementById('status').textContent.startsWith('Successfully'));

    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/7');
    expect(document.getElementById('status').textContent).toBe('Successfully compared 3 segments');
    expect(document.querySelectorAll('#segmentsTableBody tr')).toHaveLength(3);
  });

  it('shares its lookups with Compare vs my PRs, so that costs no extra requests', async () => {
    stub();
    await findMyActivities();
    options()[0].click();
    await until(() => document.getElementById('status').textContent.startsWith('Successfully'));

    const before = sent.filter(r => r.action === 'fetchSegmentHistory').length;
    await loadPersonalRecords();

    expect(before).toBe(3);
    expect(sent.filter(r => r.action === 'fetchSegmentHistory')).toHaveLength(3);
    expect(document.getElementById('status').textContent).toBe('Found your PR for 3 of 3 segments');
  });

  it('says so when none of your other activities share these segments', async () => {
    stub({ recent: {} });
    await findMyActivities();

    expect(options()).toHaveLength(0);
    expect(document.getElementById('status').textContent).toContain('None of your other activities');
  });

  it('asks for activity 1 first', async () => {
    stub();
    document.getElementById('activity1').value = '';
    await findMyActivities();

    expect(sent).toHaveLength(0);
    expect(document.getElementById('status').textContent).toContain('Activity 1');
  });

  it('skips a Strava tab whose content script is gone, as after an extension update', async () => {
    stub({
      tabs: [
        { id: 30, url: 'https://www.strava.com/dashboard' },
        { id: 10, url: 'https://www.strava.com/activities/1' }
      ]
    });
    await findMyActivities();

    expect(options()).toHaveLength(3);
    // It may be asked whether it is alive, but is never given work.
    const toStaleTab = sent.filter(r => r.tabId === 30).map(r => r.action);
    expect(toStaleTab.length).toBeGreaterThan(0);
    expect(toStaleTab.every(action => action === 'ping')).toBe(true);
  });
});

describe('recent comparisons', () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const select = () => document.getElementById('recentSelect');
  let store;
  let read;

  const open = async (saved = {}) => {
    store = { ...saved };
    read = [];
    await loadPopup({
      storage: storageWith(store),
      tabs: {
        ...stubChrome().tabs,
        query: async () => [
          { id: 1, url: 'https://www.strava.com/activities/1' },
          { id: 2, url: 'https://www.strava.com/activities/2' },
          { id: 3, url: 'https://www.strava.com/activities/3' }
        ],
        sendMessage: async (tabId, request) => {
          if (request.action === 'ping') return { ok: true };
          read.push(tabId);
          return {
            ok: true,
            data: {
              title: `Ride ${tabId} | Ride | Strava`,
              athleteName: 'Ada',
              activityStats: [],
              segments: [{ segmentId: '1', occurrence: 0, name: 'Climb', time: `5:0${tabId}` }]
            }
          };
        }
      }
    });
    await settle();
  };

  it('is hidden until something has been compared', async () => {
    await open();
    expect(select().classList.contains('hidden')).toBe(true);
  });

  it('remembers a comparison, naming two of your own rides by their titles', async () => {
    await open();
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
    await compareActivities();

    expect(store.recentComparisons).toHaveLength(1);
    expect(store.recentComparisons[0]).toMatchObject({
      activity1Id: '1',
      activity2Id: '2',
      label1: 'Ride 1',
      label2: 'Ride 2',
      netSeconds: 1
    });
    expect(select().classList.contains('hidden')).toBe(false);
    expect(select().options[1].textContent).toMatch(/^Ride 1 vs Ride 2 · \+0:01 · /);
  });

  it('compares a pair from the list again', async () => {
    await open({
      recentComparisons: [{ activity1Id: '3', activity2Id: '1', label1: 'Ride 3', label2: 'Ride 1', netSeconds: -2 }]
    });

    select().value = '0';
    select().dispatchEvent(new Event('change'));
    await settle();

    expect(document.getElementById('activity1').value).toBe('https://www.strava.com/activities/3');
    expect(document.getElementById('activity2').value).toBe('https://www.strava.com/activities/1');
    expect(read.sort()).toEqual([1, 3]);
    // Back on the heading, ready for the next pick.
    expect(select().value).toBe('');
  });

  it('does nothing when the heading is chosen', async () => {
    await open({
      recentComparisons: [{ activity1Id: '3', activity2Id: '1', label1: 'Ride 3', label2: 'Ride 1' }]
    });

    select().value = '';
    select().dispatchEvent(new Event('change'));
    await settle();

    expect(read).toEqual([]);
  });

  it('shows a hostile title as text', async () => {
    await open({
      recentComparisons: [{ activity1Id: '3', activity2Id: '1', label1: '<b>x</b>', label2: 'Ride 1' }]
    });
    expect(select().options[1].textContent).toContain('<b>x</b>');
    expect(select().querySelector('b')).toBeNull();
  });
});

describe('sharing and release links in the help panel', () => {
  const STORE = 'https://chromewebstore.google.com/detail/strava-segment-comparator/pmonmdmnhikbkjjcggjaglmfkjhmcefm';

  beforeEach(async () => {
    await loadPopup();
  });

  it('links to the store page and the GitHub releases, each in a new tab', () => {
    const store = document.getElementById('storeLink');
    const releases = document.getElementById('releasesLink');
    expect(store.getAttribute('href')).toBe(STORE);
    expect(releases.getAttribute('href')).toBe('https://github.com/greenido/StravaSegmentComparer-extension/releases');
    for (const link of [store, releases]) {
      expect(link.target).toBe('_blank');
      expect(link.rel).toContain('noopener');
    }
  });

  it('puts the store page in every share link', () => {
    const links = [...document.querySelectorAll('.help-share a')];
    expect(links).toHaveLength(3);
    links.forEach(link => expect(decodeURIComponent(link.getAttribute('href'))).toContain(STORE));
  });

  it('copies the store link', async () => {
    const copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => copied.push(text) },
      configurable: true
    });

    document.getElementById('copyStoreLinkBtn').click();
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));

    expect(copied).toEqual([STORE]);
    expect(document.getElementById('status').textContent).toBe('Store link copied to the clipboard');
  });
});

describe('asking for a rating, once', () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const prompt = () => document.getElementById('ratePrompt');
  const shown = () => !prompt().classList.contains('hidden');
  let store;
  let created;
  let commonSegment;

  const open = async (saved = {}) => {
    store = { ...saved };
    created = [];
    commonSegment = true;
    await loadPopup({
      storage: storageWith(store),
      tabs: {
        ...stubChrome().tabs,
        query: async () => [
          { id: 1, url: 'https://www.strava.com/activities/1' },
          { id: 2, url: 'https://www.strava.com/activities/2' }
        ],
        create: async options => {
          created.push(options);
          return { id: 9 };
        },
        sendMessage: async (tabId, request) => {
          if (request.action === 'ping') return { ok: true };
          const segmentId = commonSegment ? '1' : String(tabId * 10);
          return {
            ok: true,
            data: {
              title: `Ride ${tabId} | Ride | Strava`,
              athleteName: 'Ada',
              activityStats: [],
              segments: [{ segmentId, occurrence: 0, name: 'Climb', time: `5:0${tabId}` }]
            }
          };
        }
      }
    });
    await settle();
    document.getElementById('activity1').value = 'https://www.strava.com/activities/1';
    document.getElementById('activity2').value = 'https://www.strava.com/activities/2';
  };

  it('waits for the third comparison', async () => {
    await open();
    await compareActivities();
    await compareActivities();
    expect(shown()).toBe(false);

    await compareActivities();
    expect(shown()).toBe(true);
    expect(store.ratePrompt).toEqual({ comparisons: 3, asked: true });
  });

  it('does not count a comparison with no segments in common', async () => {
    await open({ ratePrompt: { comparisons: 2, asked: false } });
    commonSegment = false;
    await compareActivities();
    expect(shown()).toBe(false);
    expect(store.ratePrompt).toEqual({ comparisons: 2, asked: false });
  });

  it('opens the review page in a new tab and goes away', async () => {
    await open({ ratePrompt: { comparisons: 2, asked: false } });
    await compareActivities();

    document.getElementById('ratePromptRate').click();
    expect(created).toEqual([{ url: `${document.getElementById('storeLink').href}/reviews` }]);
    expect(shown()).toBe(false);
  });

  it('goes away on No thanks, the close button or Escape', async () => {
    for (const close of [
      () => document.getElementById('ratePromptDismiss').click(),
      () => document.getElementById('ratePromptClose').click(),
      () => prompt().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    ]) {
      await open({ ratePrompt: { comparisons: 2, asked: false } });
      await compareActivities();
      expect(shown()).toBe(true);
      close();
      expect(shown()).toBe(false);
      expect(created).toEqual([]);
    }
  });

  it('never asks again once asked, even unanswered', async () => {
    await open({ ratePrompt: { comparisons: 3, asked: true } });
    await compareActivities();
    await compareActivities();
    expect(shown()).toBe(false);
    expect(store.ratePrompt).toEqual({ comparisons: 3, asked: true });
  });
});

describe('your PRs added up', () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };

  it('says in the summary how far activity 1 was from the sum of your PRs', async () => {
    const matched = [
      row({ time_1: '5:10', pr_time: '5:00', pr_time_seconds: 300 }),
      row({ name: 'Kings Mountain', time_1: '2:00', pr_time: '1:55', pr_time_seconds: 115 })
    ];
    await loadPopup({
      storage: storageWith({ athlete1Name: 'Ada', athlete2Name: 'Grace', comparisonResults: { matched } })
    });
    await settle();

    expect(document.querySelector('.summary-pr-total').textContent).toBe(
      'Your PRs on these 2 segments add up to 6:55; Ada took 7:10 (+0:15 vs your PRs)'
    );
  });

  it('says nothing before Compare vs my PRs', async () => {
    await loadPopup({ storage: storageWith({ comparisonResults: { matched: [row()] } }) });
    await settle();
    expect(document.querySelector('.summary-pr-total')).toBeNull();
  });
});

describe('copying the summary as an image', () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const status = () => document.getElementById('status');
  let drawn;
  let written;
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  const realToBlob = HTMLCanvasElement.prototype.toBlob;

  beforeEach(async () => {
    drawn = [];
    written = [];
    HTMLCanvasElement.prototype.getContext = () => ({
      scale: () => {},
      fillRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      setLineDash: () => {},
      measureText: text => ({ width: text.length * 7 }),
      fillText: text => drawn.push(text)
    });
    HTMLCanvasElement.prototype.toBlob = function toBlob(done) {
      done({ type: 'image/png', size: this.width * this.height });
    };
    globalThis.ClipboardItem = class {
      constructor(items) {
        this.items = items;
      }
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: async items => written.push(...items) },
      configurable: true
    });

    await loadPopup({
      storage: storageWith({
        athlete1Name: 'Ada',
        athlete2Name: 'Grace',
        comparisonResults: {
          matched: [
            row({ name: 'Kings Mountain', time_diff: '+0:42', time_diff_seconds: 42 }),
            row({ name: 'Page Mill', time_diff: '-0:10', time_diff_seconds: -10 })
          ]
        }
      })
    });
    await settle();
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = realGetContext;
    HTMLCanvasElement.prototype.toBlob = realToBlob;
  });

  it('copies a PNG that says what the summary panel says', async () => {
    document.getElementById('imageBtn').click();
    await settle();

    expect(written).toHaveLength(1);
    expect(written[0].items['image/png'].type).toBe('image/png');
    expect(drawn).toContain('+0:32');
    expect(drawn).toContain('Grace slower than Ada across 2 matched segments');
    expect(drawn.some(text => text.startsWith('Biggest losses:') && text.includes('Kings Mountain +0:42'))).toBe(true);
    expect(drawn.some(text => text.startsWith('Biggest gains:') && text.includes('Page Mill -0:10'))).toBe(true);
    expect(status().textContent).toContain('Summary image copied');
  });

  it('downloads the image when the clipboard refuses it', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async () => {
          throw new Error('Document is not focused');
        }
      },
      configurable: true
    });
    const downloads = [];
    globalThis.URL.createObjectURL = () => 'blob:stub';
    globalThis.URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function click() {
      downloads.push(this.download);
    };

    document.getElementById('imageBtn').click();
    await settle();

    expect(downloads).toEqual(['strava_segment_comparison.png']);
    expect(status().textContent).toContain('downloaded instead');
  });

  it('cuts a line short rather than letting it run off the card', async () => {
    expect(fitText({ measureText: text => ({ width: text.length * 10 }) }, 'a'.repeat(100), 200)).toHaveLength(20);
  });
});

describe('the gap chart in the image', () => {
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  const realToBlob = HTMLCanvasElement.prototype.toBlob;
  let bars;

  beforeEach(() => {
    bars = [];
    HTMLCanvasElement.prototype.getContext = () => {
      const ctx = {
        fillStyle: null,
        globalAlpha: 1,
        scale: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        setLineDash: () => {},
        measureText: text => ({ width: text.length * 7 }),
        fillText: () => {},
        fillRect: (x, y, width) => {
          if (ctx.fillStyle === '#dc2626' || ctx.fillStyle === '#16a34a') bars.push({ x, width, alpha: ctx.globalAlpha });
        }
      };
      return ctx;
    };
    HTMLCanvasElement.prototype.toBlob = done => done({ type: 'image/png' });
    globalThis.ClipboardItem = class {};
    Object.defineProperty(navigator, 'clipboard', { value: { write: async () => {} }, configurable: true });
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = realGetContext;
    HTMLCanvasElement.prototype.toBlob = realToBlob;
  });

  it('places the bars as the popup does', async () => {
    await loadPopup({
      storage: storageWith({
        comparisonResults: {
          matched: [
            row({ name: 'Full lap', time_diff_seconds: 30, span: { start: 0, end: 1000 } }),
            row({ name: 'Climb', time_diff_seconds: 10, span: { start: 200, end: 400 } })
          ]
        }
      })
    });
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));

    document.getElementById('imageBtn').click();
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));

    // The lap first and lighter, then the climb inside it at a fifth the width.
    expect(bars).toHaveLength(2);
    expect(bars[0].alpha).toBeLessThan(1);
    expect(bars[1].alpha).toBe(1);
    expect(bars[1].width * 5).toBeCloseTo(bars[0].width, 5);
    expect(bars[1].x - bars[0].x).toBeCloseTo(bars[0].width / 5, 5);
  });
});

describe('more than two activities', () => {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  const headers = () => [...document.querySelectorAll('#segmentsTable thead th')].map(th => th.textContent);
  const extraInputs = () => [...document.querySelectorAll('#extraActivities input')];
  const addBtn = () => document.getElementById('addActivityBtn');
  const status = () => document.getElementById('status');
  let store;
  let read;

  // Activity 1..4 by Ada, Grace, Ken and Lin; segment 3 is not in Lin's ride.
  const athletes = { 1: 'Ada', 2: 'Grace', 3: 'Ken', 4: 'Lin' };
  const times = {
    1: ['5:00', '2:00', '1:00'],
    2: ['5:10', '1:50', '1:05'],
    3: ['4:55', '2:05', '0:58'],
    4: ['5:20', '2:10']
  };
  // Power and heart rate per activity and segment, for the suites that want them.
  let readings = {};

  const open = async (saved = {}) => {
    store = { ...saved };
    read = [];
    await loadPopup({
      storage: storageWith(store),
      tabs: {
        ...stubChrome().tabs,
        query: async () => [1, 2, 3, 4].map(id => ({ id, url: `https://www.strava.com/activities/${id}` })),
        sendMessage: async (tabId, request) => {
          if (request.action === 'ping') return { ok: true };
          read.push(tabId);
          return {
            ok: true,
            data: {
              athleteName: athletes[tabId],
              activityStats: [{ label: 'Distance', value: '10 km' }],
              segments: times[tabId].map((time, i) => ({
                segmentId: String(i + 1),
                occurrence: 0,
                name: `Segment ${i + 1}`,
                time,
                ...((readings[tabId] || [])[i] || {})
              }))
            }
          };
        }
      }
    });
    await settle();
  };

  const fill = urls => {
    document.getElementById('activity1').value = urls[0];
    document.getElementById('activity2').value = urls[1];
    urls.slice(2).forEach(url => {
      addBtn().click();
      extraInputs().pop().value = url;
    });
  };
  const url = id => `https://www.strava.com/activities/${id}`;

  describe('power and heart rate', () => {
    beforeEach(async () => {
      readings = {
        1: [{ power: '250 W', heartRate: '150 bpm' }, { power: '300 W', heartRate: '160 bpm' }],
        2: [{ power: '240 W', heartRate: '155 bpm' }, { power: '320 W' }],
        // Ken has no power meter.
        3: [{ heartRate: '140 bpm' }, { heartRate: '150 bpm' }]
      };
      await open();
      fill([url(1), url(2), url(3)]);
      await compareActivities();
    });

    afterEach(() => {
      readings = {};
    });

    const column = label => {
      // The active sort column carries its arrow after the label.
      const index = headers().findIndex(text => text.replace(/[▲▼]$/, '') === label);
      return [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.children[index]);
    };

    it('stays behind Show all columns, as for two', () => {
      expect(headers().some(label => label.startsWith('Power'))).toBe(false);

      document.getElementById('columnsToggle').click();
      expect(headers().slice(6)).toEqual([
        'Power (Ada)',
        'Power (Grace)',
        'Power Diff (Grace)',
        'Power (Ken)',
        'Power Diff (Ken)',
        'HR (Ada)',
        'HR (Grace)',
        'HR Diff (Grace)',
        'HR (Ken)',
        'HR Diff (Ken)'
      ]);
    });

    it('gives each activity its reading and its difference from activity 1', () => {
      document.getElementById('columnsToggle').click();

      expect(column('Power (Grace)').map(td => td.textContent)).toEqual(['240 W', '320 W', 'N/A']);
      expect(column('Power Diff (Grace)')[0].firstChild.textContent).toBe('-10 W');
      expect(column('Power Diff (Grace)')[1].style.backgroundColor).toContain('34, 197, 94');
      // No power meter is unknown, not zero.
      expect(column('Power Diff (Ken)')[0].textContent).toBe('N/A');
      expect(column('HR Diff (Ken)').map(td => td.textContent)).toEqual(['-10 bpm', '-10 bpm', 'N/A']);
      // Heart rate stays unshaded.
      expect(column('HR Diff (Ken)')[0].style.backgroundColor).toBe('');
    });

    it('sorts by a power diff, biggest first', () => {
      document.getElementById('columnsToggle').click();
      [...document.querySelectorAll('#segmentsTable thead th')].find(th => th.textContent === 'Power Diff (Grace)').click();

      expect(column('Power Diff (Grace)').map(td => td.firstChild.textContent)).toEqual(['+20 W', '-10 W', 'N/A']);
    });

    it('puts them in the CSV', async () => {
      const csv = await capturedCsv(() => exportAsCSV());
      const [header, first] = csv.split('\n');
      expect(header).toContain('"Power Diff (Grace)","Power (Ken)"');
      expect(first).toContain('"250 W","240 W","-10 W","N/A","N/A","150 bpm","155 bpm","+5 bpm","140 bpm","-10 bpm"');
    });
  });

  describe('the extra fields', () => {
    it('adds fields for activities 3 to 5, then stops offering more', async () => {
      await open();

      addBtn().click();
      addBtn().click();
      expect(addBtn().classList.contains('hidden')).toBe(false);
      addBtn().click();

      expect(extraInputs().map(input => input.id)).toEqual(['activity3', 'activity4', 'activity5']);
      expect(document.querySelector('label[for="activity5"]').textContent).toBe('Activity 5 URL:');
      expect(addBtn().classList.contains('hidden')).toBe(true);
    });

    it('numbers the fields again after one is removed, and saves them', async () => {
      await open();
      addBtn().click();
      addBtn().click();
      extraInputs()[0].value = url(3);
      extraInputs()[1].value = url(4);

      document.querySelector('.extra-activity-remove').click();
      await settle();

      expect(extraInputs().map(input => [input.id, input.value])).toEqual([['activity3', url(4)]]);
      expect(store.extraActivities).toEqual([url(4)]);
    });

    it('comes back when the popup opens again', async () => {
      await open({ extraActivities: [url(3)] });
      expect(extraInputs().map(input => input.value)).toEqual([url(3)]);
    });
  });

  describe('a comparison of three', () => {
    beforeEach(async () => {
      await open();
      fill([url(1), url(2), url(3)]);
      await compareActivities();
    });

    it('reads every activity once', () => {
      expect(read.sort()).toEqual([1, 2, 3]);
    });

    it('shows activity 1 and each diff in the popup, every time on request', () => {
      expect(headers()).toEqual(['Segment Name', 'Time (Ada)', 'Diff (Grace)', 'Diff (Ken)']);

      document.getElementById('columnsToggle').click();
      expect(headers()).toEqual([
        'Segment Name',
        'Time (Ada)',
        'Time (Grace)',
        'Diff (Grace)',
        'Time (Ken)',
        'Diff (Ken)'
      ]);
    });

    it('shades each diff against activity 1', () => {
      const firstRow = document.querySelector('#segmentsTableBody tr');
      expect(firstRow.children[2].firstChild.textContent).toBe('+0:10');
      expect(firstRow.children[2].style.backgroundColor).toContain('220, 38, 38');
      expect(firstRow.children[3].firstChild.textContent).toBe('-0:05');
      expect(firstRow.children[3].style.backgroundColor).toContain('34, 197, 94');
    });

    it('ranks everyone in the summary', () => {
      const items = [...document.querySelectorAll('.standings li')].map(li => li.textContent);
      // Nets: Grace +0:10 -0:10 +0:05 = +0:05; Ken -0:05 +0:05 -0:02 = -0:02.
      expect(items).toEqual([
        'Ken-0:02fastest on 2',
        'Adaactivity 1fastest on 0',
        'Grace+0:05fastest on 1'
      ]);
      expect(document.querySelector('.summary-caption').textContent).toBe(
        'Across 3 segments ridden by all 3 activities, against Ada'
      );
    });

    it('sorts by a diff column, biggest loss first', () => {
      [...document.querySelectorAll('#segmentsTable thead th')].find(th => th.textContent === 'Diff (Grace)').click();
      const names = [...document.querySelectorAll('#segmentsTableBody tr')].map(tr => tr.querySelector('a, td').textContent);
      expect(names[0]).toContain('Segment 1');
      expect(names[2]).toContain('Segment 2');
    });

    it('exports every activity\'s time and diff', async () => {
      const csv = await capturedCsv(() => exportAsCSV());
      const [header, first] = csv.split('\n');
      expect(header).toBe(
        '"Segment Name","Time (Ada)","Time (Grace)","Diff (Grace)","Time (Ken)","Diff (Ken)"'
      );
      expect(first).toBe('"Segment 1","5:00","5:10","+0:10","4:55","-0:05"');
    });

    it('copies the standings as text', async () => {
      const copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async text => copied.push(text) },
        configurable: true
      });
      document.getElementById('copyBtn').click();
      await settle();
      expect(copied[0]).toContain('1. Ken (-0:02 vs Ada) · fastest on 2');
    });

    it('says the PR lookup and the image are for two activities', async () => {
      await loadPersonalRecords();
      expect(status().textContent).toContain('Compare vs my PRs works on a comparison of two activities');

      document.getElementById('imageBtn').click();
      await settle();
      expect(status().textContent).toContain('The image is for a comparison of two activities');
    });

    it('leaves out the side-by-side stats panels', () => {
      expect(document.getElementById('activityStatsSection')).toBeNull();
    });

    it('is restored as it was the next time the popup opens', async () => {
      const saved = store;
      await open(saved);
      expect(headers()).toEqual(['Segment Name', 'Time (Ada)', 'Diff (Grace)', 'Diff (Ken)']);
      expect(document.querySelectorAll('.standings li')).toHaveLength(3);
    });

    it('redoes the comparison with a new activity 1 on swap', async () => {
      document.getElementById('swapBtn').click();
      await settle();
      expect(headers()).toEqual(['Segment Name', 'Time (Grace)', 'Diff (Ada)', 'Diff (Ken)']);
    });
  });

  it('lists activity 1\'s segments that not everyone rode', async () => {
    await open();
    fill([url(1), url(2), url(4)]);
    await compareActivities();

    expect(document.querySelectorAll('#segmentsTableBody tr')).toHaveLength(2);
    expect(document.getElementById('unmatchedSection').textContent).toContain(
      '1 segment only in Ada, not ridden in all 3'
    );
  });

  it('refuses the same activity in two fields', async () => {
    await open();
    fill([url(1), url(2), url(1)]);
    await compareActivities();

    expect(status().textContent).toBe('The same activity is in two of the fields');
    expect(read).toEqual([]);
  });

  it('compares two again when a recent pair is picked, dropping the extra fields', async () => {
    await open({ recentComparisons: [{ activity1Id: '1', activity2Id: '2', label1: 'Ada', label2: 'Grace' }] });
    fill([url(3), url(4), url(1)]);

    const select = document.getElementById('recentSelect');
    select.value = '0';
    select.dispatchEvent(new Event('change'));
    await settle();

    expect(extraInputs()).toEqual([]);
    expect(read.sort()).toEqual([1, 2]);
    expect(headers()).toContain('Time Diff');
  });
});
