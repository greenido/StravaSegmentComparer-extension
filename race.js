/**
 * Ghost race: two efforts on the same course, replayed as if they had started
 * together.
 *
 * Pure like utils.js, whose parsing helpers it uses: no DOM, no chrome APIs.
 * race-view.js draws what this works out.
 *
 * A race is a course made of one or more legs (a segment each) laid end to
 * end. Each rider is a pair of rising arrays, metres along the course (`d`)
 * and seconds since the start (`t`), so "where are they now" and "when were
 * they here" are the same lookup in opposite directions.
 */

// How far a stretch of the recording may be from Strava's own time for the
// effort before it is not trusted to be that effort.
const RACE_TIME_TOLERANCE_S = 2;
// The share of a ride's efforts that must line up with its recording.
const RACE_MIN_AGREEMENT = 0.8;
// How much better segment lengths must fit before they overrule `time[0]`.
const RACE_CLEARLY_CLOSER = 0.85;
// Two GPS tracks of one segment differ by a percent or two. Beyond this, one
// of them took a detour or lost signal, and lining them up is approximate.
const RACE_DISTANCE_MISMATCH = 0.05;
// Speed is averaged over this long: second-by-second GPS speed is mostly noise.
const RACE_SPEED_WINDOW_S = 10;

/** Index of the first value in rising `xs` that is at least `x`. */
function firstAtLeast(xs, x) {
  let low = 0;
  let high = xs.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (xs[middle] < x) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The value of `ys` where rising `xs` reaches `x`, held flat past either end. */
function interpolate(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  const last = xs.length - 1;
  if (x >= xs[last]) return ys[last];

  const i = firstAtLeast(xs, x);
  const step = xs[i] - xs[i - 1];
  return step > 0 ? ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / step : ys[i];
}

/**
 * What to subtract from an effort's sample positions to index `stream`.
 *
 * Strava counts positions from the true start of the ride, but when the
 * athlete hides their start the recording it serves begins later, at
 * `time[0]` seconds. Used as they are, positions then point at the wrong
 * stretch of road, with nothing to show for it.
 *
 * With a sample every second, `time[0]` samples are missing. A pause inside
 * the hidden part makes it fewer. The efforts' own times rule out most wrong
 * answers, but on a ride without pauses a shifted stretch lasts just as long,
 * so among the offsets that fit the times, the segments' lengths decide.
 *
 * @param {{time: number[], distance: number[]}} stream
 * @param {Array<{samples: {start: number, end: number}, seconds: number, metres: number|null}>} efforts
 * @returns {number|null} null when no offset fits the efforts
 */
function streamOffset(stream, efforts) {
  const { time, distance } = stream;
  const known = (efforts || []).filter(effort => effort.samples && Number.isFinite(effort.seconds));
  if (!known.length) return null;

  const candidates = [];
  for (let offset = Math.max(0, Math.round(time[0])); offset >= 0; offset--) {
    let agreeing = 0;
    let timeError = 0;
    let lengthError = 0;
    let lengths = 0;

    known.forEach(({ samples, seconds, metres }) => {
      const from = samples.start - offset;
      const to = samples.end - offset;
      const error = Math.abs(time[to] - time[from] - seconds);
      // Also false for a stretch outside the recording, where it is NaN.
      if (!(error <= RACE_TIME_TOLERANCE_S)) return;
      agreeing += 1;
      timeError += error;
      if (metres > 0) {
        // Capped, so one lost GPS signal does not outvote the rest.
        lengthError += Math.min(100, Math.abs(distance[to] - distance[from] - metres));
        lengths += 1;
      }
    });
    candidates.push({ offset, agreeing, timeError, lengthError: lengths ? lengthError / lengths : 0 });
  }

  const agreeing = Math.max(...candidates.map(candidate => candidate.agreeing));
  if (agreeing / known.length < RACE_MIN_AGREEMENT) return null;

  const agree = candidates.filter(candidate => candidate.agreeing === agreeing);
  const timeError = Math.min(...agree.map(candidate => candidate.timeError));
  const fitting = agree.filter(candidate => candidate.timeError === timeError);
  const closest = fitting.reduce((best, next) => (next.lengthError < best.lengthError ? next : best));
  // fitting[0] is the one nearest the usual answer. A few efforts' lengths are
  // noisy enough to miss by seconds, so it is only given up for a clear win.
  return closest.lengthError < fitting[0].lengthError * RACE_CLEARLY_CLOSER ? closest.offset : fitting[0].offset;
}

/**
 * One rider's recording of one segment, stretched to `length` metres and to
 * Strava's official time, so the race ends on exactly the gap in the table.
 *
 * @returns {object|null} null when the recording does not hold this effort
 */
function measuredTrack(stream, offset, samples, seconds, length) {
  if (!stream || offset === null || !samples) return null;

  const from = samples.start - offset;
  const to = samples.end - offset;
  if (from < 0 || to >= stream.time.length || to <= from) return null;

  const taken = stream.time[to] - stream.time[from];
  const covered = stream.distance[to] - stream.distance[from];
  if (!(taken > 0) || !(covered > 0) || Math.abs(taken - seconds) > RACE_TIME_TOLERANCE_S) return null;

  const d = [];
  const t = [];
  for (let i = from; i <= to; i++) {
    const along = ((stream.distance[i] - stream.distance[from]) / covered) * length;
    // Never backwards: a GPS wobble must not put a rider in two places.
    d.push(Math.min(length, Math.max(d.length ? d[d.length - 1] : 0, along)));
    t.push(((stream.time[i] - stream.time[from]) / taken) * seconds);
  }

  const series = key => (stream[key] ? stream[key].slice(from, to + 1) : d.map(() => null));
  return { d, t, altitude: series('altitude'), watts: series('watts'), heartrate: series('heartrate'), covered };
}

/** The same without a recording: steady speed, right only at both ends. */
function steadyTrack(seconds, length, watts, heartrate) {
  return {
    d: [0, length],
    t: [0, seconds],
    altitude: [null, null],
    watts: [watts, watts],
    heartrate: [heartrate, heartrate],
    covered: null
  };
}

/**
 * The race over `rows` of the comparison, in the order given.
 *
 * A leg is second by second only when both riders' recordings hold it. One
 * real track against one steady one would show surges that are only the
 * difference between the two methods.
 *
 * @param {Array} rows  matched rows from compareSegmentLists
 * @param {Array<{stream: object, offset: number|null}|null>} recordings  per rider
 * @returns {object|null} null when no row has a time for both and a length
 */
function buildRace(rows, recordings = []) {
  const riders = [0, 1].map(() => ({ d: [], t: [], altitude: [], watts: [], heartrate: [] }));
  const legs = [];
  let length = 0;

  (rows || []).forEach(row => {
    const seconds = [parseTimeToSeconds(row.time_1), parseTimeToSeconds(row.time_2)];
    const legLength = parseDistance(row.distance);
    if (!seconds.every(value => value > 0) || !(legLength > 0)) return;

    const samples = [row.samples_1, row.samples_2];
    let tracks = [0, 1].map(k => {
      const recording = recordings[k];
      return recording ? measuredTrack(recording.stream, recording.offset, samples[k], seconds[k], legLength) : null;
    });
    const measured = tracks.every(Boolean);
    if (!measured) {
      tracks = [
        steadyTrack(seconds[0], legLength, parsePower(row.power_1), parseHeartRate(row.hr_1)),
        steadyTrack(seconds[1], legLength, parsePower(row.power_2), parseHeartRate(row.hr_2))
      ];
    }

    tracks.forEach((track, k) => {
      const rider = riders[k];
      const startedAt = rider.t.length ? rider.t[rider.t.length - 1] : 0;
      track.d.forEach((d, i) => {
        rider.d.push(length + d);
        rider.t.push(startedAt + track.t[i]);
        ['altitude', 'watts', 'heartrate'].forEach(key => rider[key].push(track[key][i] ?? null));
      });
    });

    legs.push({
      name: row.name,
      start: length,
      end: length + legLength,
      measured,
      mismatch:
        measured &&
        Math.abs(tracks[0].covered - tracks[1].covered) / Math.max(tracks[0].covered, tracks[1].covered) >
          RACE_DISTANCE_MISMATCH
    });
    length += legLength;
  });

  if (!legs.length) return null;

  riders.forEach(rider => {
    rider.finish = rider.t[rider.t.length - 1];
  });
  return { length, legs, riders, duration: Math.max(...riders.map(rider => rider.finish)) };
}

/**
 * The race at `clock` seconds.
 *
 * The gap is how long ago the leader passed the point where the follower is
 * now, which is how a time gap is given on the road. Positive means rider 2 is
 * behind, the sign of every other difference in the extension.
 */
function raceAt(race, clock) {
  const positions = race.riders.map(rider => interpolate(rider.t, rider.d, clock));
  const finalGap = race.riders[1].finish - race.riders[0].finish;

  let gapSeconds;
  if (clock >= race.duration) {
    gapSeconds = finalGap;
  } else if (positions[0] === positions[1]) {
    gapSeconds = 0;
  } else {
    const follower = positions[0] < positions[1] ? 0 : 1;
    const leader = race.riders[1 - follower];
    const passed = interpolate(leader.d, leader.t, positions[follower]);
    gapSeconds = (clock - passed) * (follower === 1 ? 1 : -1);
  }

  const front = Math.max(...positions);
  return {
    positions,
    gapSeconds,
    gapMetres: Math.abs(positions[0] - positions[1]),
    leg: race.legs.find(leg => front <= leg.end) || race.legs[race.legs.length - 1]
  };
}

/** Rider 2's time minus rider 1's at `count + 1` even steps along the course. */
function raceGapProfile(race, count = 240) {
  return Array.from({ length: count + 1 }, (_, i) => {
    const distance = (race.length * i) / count;
    const [first, second] = race.riders.map(rider => interpolate(rider.d, rider.t, distance));
    return { distance, gap: second - first };
  });
}

/**
 * The tenth of the course where the gap moved most, whichever way: the answer
 * to "where did it happen?" without watching. null when it barely moved.
 */
function raceDecisiveStretch(profile) {
  const window = Math.max(1, Math.round((profile.length - 1) / 10));
  let best = null;
  for (let i = window; i < profile.length; i++) {
    const change = profile[i].gap - profile[i - window].gap;
    if (!best || Math.abs(change) > Math.abs(best.change)) {
      best = { from: profile[i - window].distance, to: profile[i].distance, change };
    }
  }
  return best && Math.abs(best.change) >= 1 ? best : null;
}

/** Speed, power and heart rate of one rider at `clock`; null where unknown. */
function riderReadings(rider, clock) {
  const at = Math.min(clock, rider.finish);
  const from = Math.max(0, Math.min(at - RACE_SPEED_WINDOW_S / 2, rider.finish - RACE_SPEED_WINDOW_S));
  const to = Math.min(rider.finish, from + RACE_SPEED_WINDOW_S);
  const i = firstAtLeast(rider.t, at);

  return {
    metresPerSecond: (interpolate(rider.t, rider.d, to) - interpolate(rider.t, rider.d, from)) / (to - from),
    watts: rider.watts[i],
    heartrate: rider.heartrate[i]
  };
}

/** "24.1 km/h" or "4:10 /km", in the unit of `rateLike`, a rate from the table. */
function formatRaceSpeed(metresPerSecond, rateLike) {
  const { kind = 'speed', unit = 'km/h' } = parseRate(rateLike) || {};
  const kmh = metresPerSecond * 3.6;
  if (kind === 'speed') return `${(unit === 'mph' ? kmh / KM_PER_MILE : kmh).toFixed(1)} ${unit}`;
  // Slower than an hour per kilometre is standing still, not a pace.
  if (kmh < 1) return `– ${unit}`;
  return `${formatSecondsToTime(Math.round((3600 / kmh) * (unit === '/mi' ? KM_PER_MILE : 1)))} ${unit}`;
}

/**
 * The rows to race for a whole ride: as much of it as possible with no road
 * raced twice.
 *
 * Leaving out nested segments is not enough, since segments also overlap
 * partway. This is the classic choice of non-overlapping intervals covering
 * the most, on activity 1's ride, and then any that still overlap in
 * activity 2's are dropped, shortest first.
 */
function wholeRideRows(matched) {
  const rows = (matched || [])
    .filter(
      row =>
        row.samples_1 &&
        row.samples_2 &&
        parseTimeToSeconds(row.time_1) > 0 &&
        parseTimeToSeconds(row.time_2) > 0 &&
        parseDistance(row.distance) > 0
    )
    .sort((a, b) => a.samples_1.end - b.samples_1.end);
  const size = row => row.samples_1.end - row.samples_1.start;

  // best[i]: the most the first i rows can cover, and which rows do it.
  const best = [{ covered: 0, row: null, previous: null }];
  rows.forEach((row, i) => {
    let j = i;
    while (j > 0 && rows[j - 1].samples_1.end > row.samples_1.start) j--;
    const covered = best[j].covered + size(row);
    best.push(covered > best[i].covered ? { covered, row, previous: best[j] } : best[i]);
  });

  const chosen = [];
  for (let node = best[best.length - 1]; node && node.row; node = node.previous) chosen.push(node.row);

  const kept = [];
  chosen
    .sort((a, b) => size(b) - size(a))
    .forEach(row => {
      const overlaps = kept.some(
        other => row.samples_2.start < other.samples_2.end && other.samples_2.start < row.samples_2.end
      );
      if (!overlaps) kept.push(row);
    });
  return kept.sort((a, b) => a.samples_1.start - b.samples_1.start);
}

if (typeof module !== 'undefined' && module.exports) {
  // The browser loads utils.js first, as a classic script; Node needs telling.
  Object.assign(globalThis, require('./utils.js'));
  module.exports = {
    interpolate,
    streamOffset,
    buildRace,
    raceAt,
    raceGapProfile,
    raceDecisiveStretch,
    riderReadings,
    formatRaceSpeed,
    wholeRideRows
  };
}
