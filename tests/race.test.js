import { describe, it, expect } from 'vitest';
import {
  interpolate,
  streamOffset,
  buildRace,
  raceAt,
  raceGapProfile,
  raceDecisiveStretch,
  riderReadings,
  formatRaceSpeed,
  wholeRideRows
} from '../race.js';

/** A recording with one sample a second at the given speeds (m/s). */
function recording(speeds, { hidden = 0, ...extra } = {}) {
  const time = [0];
  const distance = [0];
  speeds.forEach((speed, i) => {
    time.push(i + 1);
    distance.push(distance[i] + speed);
  });
  const cut = list => list.slice(hidden);
  return {
    time: cut(time),
    distance: cut(distance),
    ...Object.fromEntries(Object.entries(extra).map(([key, list]) => [key, cut(list)]))
  };
}

const steady = (seconds, speed) => Array(seconds).fill(speed);
const row = (overrides = {}) => ({
  name: 'Climb',
  distance: '1.00 km',
  time_1: '1:40',
  time_2: '2:05',
  samples_1: { start: 0, end: 100 },
  samples_2: { start: 0, end: 125 },
  ...overrides
});
// Even pace against a fast start and a fade: 60 s at 10 m/s, then 65 s for the
// remaining 400 m.
const even = { stream: recording(steady(100, 10)), offset: 0 };
const fading = { stream: recording([...steady(60, 10), ...steady(65, 400 / 65)]), offset: 0 };

describe('interpolate', () => {
  it('reads between points and holds flat past the ends', () => {
    expect(interpolate([0, 10], [0, 100], 2.5)).toBe(25);
    expect(interpolate([0, 10], [5, 100], -1)).toBe(5);
    expect(interpolate([0, 10], [5, 100], 11)).toBe(100);
  });

  it('gives the arrival time where a rider stood still', () => {
    expect(interpolate([0, 10, 10, 20], [0, 1, 31, 32], 10)).toBe(1);
  });
});

describe('streamOffset', () => {
  // Speed varies along the way, as on any real road, and there is one pause.
  const time = Array.from({ length: 300 }, (_, i) => (i < 150 ? i : i + 40));
  const distance = [0];
  for (let i = 1; i < 300; i++) distance.push(distance[i - 1] + 8 + 5 * Math.sin(i / 9));
  const effort = (start, end) => ({
    samples: { start, end },
    seconds: time[end] - time[start],
    metres: distance[end] - distance[start]
  });
  const efforts = [effort(60, 100), effort(140, 155), effort(120, 149), effort(200, 260)];
  const beforeThePause = [effort(60, 100), effort(70, 95), effort(100, 140)];
  /** As Strava serves it with the first samples hidden, `lost` seconds of them a pause. */
  const hiding = (samples, lost = 0) => ({
    time: time.slice(samples).map(t => t + lost),
    distance: distance.slice(samples)
  });

  it('is zero for a recording that starts at the start', () => {
    expect(streamOffset(hiding(0), efforts)).toBe(0);
  });

  it('is the hidden start when Strava trims the recording', () => {
    expect(streamOffset(hiding(37), efforts)).toBe(37);
  });

  it('allows for a pause inside the hidden part', () => {
    expect(streamOffset(hiding(20, 17), efforts)).toBe(20);
  });

  it('tells by the segment lengths when every shift fits the times', () => {
    expect(streamOffset(hiding(20, 17), beforeThePause)).toBe(20);
    // Without lengths there is only the usual answer to go by.
    expect(streamOffset(hiding(20, 17), beforeThePause.map(e => ({ ...e, metres: null })))).toBe(37);
  });

  it('is unknown when the efforts do not fit the recording, or there are none', () => {
    expect(streamOffset(hiding(0), efforts.map(e => ({ ...e, seconds: 500 })))).toBeNull();
    expect(streamOffset(hiding(0), [])).toBeNull();
  });
});

describe('buildRace', () => {
  it('ends on exactly the gap in the table', () => {
    const race = buildRace([row()], [even, fading]);
    expect(race.legs[0].measured).toBe(true);
    expect(race.duration).toBe(125);
    expect(raceAt(race, race.duration).gapSeconds).toBe(25);
  });

  it('cuts the right stretch out of a recording with a hidden start', () => {
    const speeds = [...steady(50, 3), ...steady(100, 10), ...steady(30, 3)];
    const hidden = { stream: recording(speeds, { hidden: 20 }), offset: 20 };
    const race = buildRace([row({ time_2: '1:40', samples_2: { start: 50, end: 150 } })], [even, hidden]);
    expect(race.legs[0].measured).toBe(true);
    expect(raceAt(race, 30).positions[1]).toBeCloseTo(300);
  });

  it('is steady for both when only one recording is usable', () => {
    const race = buildRace([row({ power_1: '250 W', hr_1: '150 bpm' })], [even, null]);
    expect(race.legs[0].measured).toBe(false);
    expect(raceAt(race, 50).positions).toEqual([500, 400]);
    expect(riderReadings(race.riders[0], 50)).toMatchObject({ watts: 250, heartrate: 150 });
  });

  it('does not trust a stretch whose time is not the effort', () => {
    const race = buildRace([row({ samples_2: { start: 0, end: 90 } })], [even, fading]);
    expect(race.legs[0].measured).toBe(false);
  });

  it('flags a leg the two recordings disagree on the length of', () => {
    const detour = { stream: recording(steady(125, 9.6)), offset: 0 };
    expect(buildRace([row()], [even, detour]).legs[0].mismatch).toBe(true);
    expect(buildRace([row()], [even, fading]).legs[0].mismatch).toBe(false);
  });

  it('lays legs end to end, adding up the gaps', () => {
    const race = buildRace([row(), row({ name: 'Sprint', time_1: '0:30', time_2: '0:20', distance: '200 m' })]);
    expect(race.length).toBe(1200);
    expect(raceAt(race, race.duration).gapSeconds).toBe(15);
    expect(raceAt(race, 10).leg.name).toBe('Climb');
    expect(raceAt(race, 125).leg.name).toBe('Sprint');
  });

  it('is null without times or a length', () => {
    expect(buildRace([row({ time_2: 'N/A' })])).toBeNull();
    expect(buildRace([row({ distance: null })])).toBeNull();
    expect(buildRace([])).toBeNull();
  });
});

describe('the gap during a race', () => {
  const race = buildRace([row()], [even, fading]);

  it('is level while they are, then opens as rider 2 fades', () => {
    expect(raceAt(race, 0).gapSeconds).toBe(0);
    expect(raceAt(race, 50).gapSeconds).toBeCloseTo(0);
    expect(raceAt(race, 90).gapSeconds).toBeGreaterThan(5);
    expect(raceAt(race, 90).gapMetres).toBeGreaterThan(50);
  });

  it('is negative while rider 2 leads', () => {
    const swapped = buildRace(
      [row({ time_1: '2:05', time_2: '1:40', samples_1: { start: 0, end: 125 }, samples_2: { start: 0, end: 100 } })],
      [fading, even]
    );
    expect(raceAt(swapped, 90).gapSeconds).toBeLessThan(-5);
  });

  it('keeps growing while the rider behind stands still', () => {
    const stopped = { stream: recording([...steady(50, 9), ...steady(25, 0), ...steady(50, 11)]), offset: 0 };
    const withStop = buildRace([row()], [even, stopped]);
    expect(raceAt(withStop, 70).gapSeconds - raceAt(withStop, 60).gapSeconds).toBeCloseTo(10);
  });

  it('says where it was decided', () => {
    const stretch = raceDecisiveStretch(raceGapProfile(race));
    expect(stretch.from).toBeGreaterThanOrEqual(590);
    expect(stretch.change).toBeCloseTo(6.25, 1);
    const level = buildRace([row({ time_2: '1:40', samples_2: { start: 0, end: 100 } })], [even, even]);
    expect(raceDecisiveStretch(raceGapProfile(level))).toBeNull();
  });
});

describe('readings', () => {
  it('averages speed over a few seconds, up to both ends', () => {
    const { riders } = buildRace([row()], [even, fading]);
    [0, 50, 100, 120].forEach(clock => expect(riderReadings(riders[0], clock).metresPerSecond).toBeCloseTo(10));
    expect(riderReadings(riders[1], 100).metresPerSecond).toBeCloseTo(400 / 65);
  });

  it('speaks the units of the table', () => {
    expect(formatRaceSpeed(10, '30 km/h')).toBe('36.0 km/h');
    expect(formatRaceSpeed(10, '18 mph')).toBe('22.4 mph');
    expect(formatRaceSpeed(4, '4:30 /km')).toBe('4:10 /km');
    expect(formatRaceSpeed(4, '7:00 /mi')).toBe('6:42 /mi');
    expect(formatRaceSpeed(0, '4:30 /km')).toBe('– /km');
    expect(formatRaceSpeed(10, null)).toBe('36.0 km/h');
  });
});

describe('wholeRideRows', () => {
  const at = (name, start, end, start2 = start, end2 = end) =>
    row({ name, samples_1: { start, end }, samples_2: { start: start2, end: end2 } });
  const names = rows => wholeRideRows(rows).map(r => r.name);

  it('covers the most road without racing any of it twice', () => {
    // Two that meet end to end beat the one straddling both.
    expect(names([at('middle', 50, 160), at('first', 0, 100), at('second', 100, 200)])).toEqual(['first', 'second']);
    expect(names([at('lap', 0, 300), at('climb', 50, 100), at('sprint', 200, 210)])).toEqual(['lap']);
  });

  it('also leaves out what overlaps in activity 2 only', () => {
    expect(names([at('long', 0, 100), at('short', 200, 250, 50, 90)])).toEqual(['long']);
  });

  it('skips rows with no position or no time', () => {
    expect(names([at('ok', 0, 10), { ...at('blind', 20, 30), samples_2: null }, { ...at('untimed', 40, 50), time_1: 'N/A' }])).toEqual(['ok']);
  });
});
