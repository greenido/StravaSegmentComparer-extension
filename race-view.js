/**
 * The ghost race panel: loads both recordings, builds the race with race.js,
 * and plays it.
 *
 * Loaded before popup.js, whose state and helpers it uses when called. One
 * race is open at a time. Recordings stay in memory while their comparison is
 * on screen and are never saved: a long ride's is over a megabyte.
 */

// How long a race takes to watch at the speed it starts with, at most.
const RACE_WATCH_SECONDS = 30;
const RACE_SPEEDS = [1, 2, 4, 8, 16, 32, 64, 128, 256];
const RACE_STAGE = { width: 640, height: 190, pad: 12, hillTop: 24, hillBottom: 104, gapTop: 124, gapBottom: 182 };

// activity id -> its recording. Only successes, so a failure is tried again.
const raceStreams = new Map();
let raceSession = null;

/** Stop and remove the race, for when its comparison leaves the screen. */
function closeRace({ forget = false } = {}) {
  if (raceSession) cancelAnimationFrame(raceSession.frame);
  raceSession = null;
  if (forget) raceStreams.clear();
  const section = document.getElementById('raceSection');
  section.replaceChildren();
  section.classList.add('hidden');
}

/** Race one row of the table. */
function raceSegment(row) {
  return runExclusive(() => openRace([row], row.name));
}

/** Race every stretch of road both rode, one after the other. */
function raceWholeRide() {
  const rows = wholeRideRows(comparison.matched);
  return runExclusive(() => openRace(rows, `The whole ride: ${rows.length} segments, end to end`));
}

/**
 * Both activities' recordings, null for one that could not be read.
 * @returns {Promise<{recordings: Array, problem: string|null}>}
 */
async function readRecordings() {
  if (!comparedIds) return { recordings: [null, null], problem: 'this comparison was saved by an older version' };

  let problem = null;
  const missing = comparedIds.filter(id => !raceStreams.has(id));
  if (missing.length) {
    showStatus('Reading both activities second by second...', 'loading');
    try {
      await withProxyTab(tabId =>
        Promise.all(
          missing.map(async activityId => {
            try {
              const response = await chrome.tabs.sendMessage(tabId, { action: 'fetchActivityStreams', activityId });
              raceStreams.set(activityId, unwrap(response).data);
            } catch (error) {
              problem = error.message;
              addLogEntry(`Recording of activity ${activityId}: ${error.message}`, 'warning');
            }
          })
        )
      );
    } catch (error) {
      problem = error.message;
    }
  }

  const recordings = comparedIds.map((id, k) => {
    const stream = raceStreams.get(id);
    if (!stream) return null;
    // Segments only one of them rode say as much about where a recording
    // starts as the shared ones do.
    const efforts = [
      ...comparison.matched.map(row => ({ samples: row[`samples_${k + 1}`], time: row[`time_${k + 1}`], distance: row.distance })),
      ...comparison[`onlyIn${k + 1}`]
    ].map(({ samples, time, distance }) => ({
      samples,
      seconds: parseTimeToSeconds(time),
      metres: parseDistance(distance)
    }));
    return { stream, offset: streamOffset(stream, efforts) };
  });
  return { recordings, problem };
}

async function openRace(rows, title) {
  closeRace();
  const { recordings, problem } = await readRecordings();
  const race = buildRace(rows, recordings);
  if (!race) {
    showStatus('Nothing to race here: a segment needs a distance and a time in both activities', 'error');
    return;
  }

  const steadyLegs = race.legs.filter(leg => !leg.measured).length;
  if (steadyLegs) {
    addLogEntry(`Race: ${steadyLegs} of ${race.legs.length} segment(s) at average speed`, 'warning');
  }
  showStatus(
    steadyLegs === race.legs.length
      ? `Racing at average speeds${problem ? `: ${problem}` : ', since the recordings could not be matched'}`
      : 'Race ready',
    steadyLegs === race.legs.length ? 'info' : 'success'
  );
  renderRace(race, title, rows[0]);
}

function raceElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** "1.2 km" or "0.7 mi", following the table's units. */
function raceDistanceText(metres, imperial) {
  return imperial ? `${(metres / METRES_PER_MILE).toFixed(1)} mi` : `${(metres / 1000).toFixed(1)} km`;
}

/** The same for a gap, which is usually too short for those. */
function raceGapDistanceText(metres, imperial) {
  if (metres >= 1000) return raceDistanceText(metres, imperial);
  return imperial ? `${Math.round(metres / 0.3048)} ft` : `${Math.round(metres)} m`;
}

function raceGapText({ gapSeconds, gapMetres }, finished, imperial) {
  const seconds = Math.round(Math.abs(gapSeconds));
  if (!seconds) return finished ? 'Finish: level' : 'Level';
  const behind = `${getDisplayName(gapSeconds > 0 ? 2 : 1)} is ${formatSecondsToTime(seconds)} behind`;
  // Once the leader has stopped at the line, the distance left is not a gap.
  return finished ? `Finish: ${behind}` : `${behind} · ${raceGapDistanceText(gapMetres, imperial)} back`;
}

/** What the race is drawn from, and how far to trust it. */
function raceNote(race) {
  const measured = race.legs.filter(leg => leg.measured).length;
  const notes = [];
  if (!measured) {
    notes.push('Average speed within each segment: only the gap at the end of a segment is exact.');
  } else if (measured < race.legs.length) {
    notes.push(`Second by second on ${measured} of ${race.legs.length} segments, average speed on the rest.`);
  } else {
    notes.push('Second by second, from both recordings.');
  }
  if (race.legs.length > 1) notes.push('Roads between these segments are left out, and none is raced twice.');

  const mismatched = race.legs.filter(leg => leg.mismatch).length;
  if (mismatched) {
    notes.push(
      race.legs.length === 1
        ? 'The two recordings disagree on how long this segment is, so the gap along the way is approximate.'
        : `On ${mismatched} segment(s) the two recordings disagree on the length, so the gap along the way is approximate there.`
    );
  }
  return notes.join(' ');
}

/**
 * The course in profile with a marker per rider, and under it the gap along
 * the way. Rider 1's marker rides above the road and rider 2's below, so they
 * stay apart when level, and each carries its number as well as its colour.
 */
function buildRaceStage(race, profile) {
  const { width, height, pad, hillTop, hillBottom, gapTop, gapBottom } = RACE_STAGE;
  const x = distance => pad + (distance / race.length) * (width - pad * 2);

  const svg = svgElement('svg', {
    class: 'race-stage',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `Course profile with both riders, and the gap along the way, ending at ${formatTimeDiff(profile[profile.length - 1].gap)}`
  });

  const source = race.riders.find(rider => rider.altitude.some(value => value !== null));
  const heights = source ? source.altitude.filter(value => value !== null) : [0];
  const low = heights.reduce((a, b) => Math.min(a, b));
  const high = heights.reduce((a, b) => Math.max(a, b));
  // A flat road should look flat, not like its two metres of wobble.
  const range = Math.max(high - low, 20);
  const roadAt = distance => {
    if (!source) return hillBottom - 20;
    const altitude = source.altitude[firstAtLeast(source.d, distance)];
    return altitude === null ? hillBottom : hillBottom - ((altitude - low) / range) * (hillBottom - hillTop);
  };

  // One shape per leg: consecutive segments need not meet, so nor should they.
  race.legs.forEach(leg => {
    const steps = Math.max(2, Math.ceil(((leg.end - leg.start) / race.length) * 300));
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      // Just inside the leg, or its first point would be the last leg's height.
      const distance = leg.start + (leg.end - leg.start) * Math.min(1, Math.max(0.001, i / steps));
      return `${x(distance).toFixed(1)},${roadAt(distance).toFixed(1)}`;
    });
    const hill = svgElement('polygon', {
      class: 'race-hill',
      points: `${x(leg.start).toFixed(1)},${hillBottom + 6} ${points.join(' ')} ${x(leg.end).toFixed(1)},${hillBottom + 6}`
    });
    const label = svgElement('title', {});
    label.textContent = leg.name;
    hill.appendChild(label);
    svg.appendChild(hill);
  });

  // Above the line rider 2 is behind, as in the chart of the whole comparison.
  const gaps = profile.map(point => point.gap);
  const top = Math.max(1, ...gaps);
  const bottom = Math.min(-1, ...gaps);
  const y = gap => gapTop + ((top - gap) / (top - bottom)) * (gapBottom - gapTop);
  [
    ['race-gap-loss', gap => Math.max(0, gap)],
    ['race-gap-gain', gap => Math.min(0, gap)]
  ].forEach(([className, clamp]) => {
    const points = profile.map(({ distance, gap }) => `${x(distance).toFixed(1)},${y(clamp(gap)).toFixed(1)}`);
    svg.appendChild(
      svgElement('polygon', {
        class: className,
        points: `${x(0)},${y(0).toFixed(1)} ${points.join(' ')} ${x(race.length)},${y(0).toFixed(1)}`
      })
    );
  });
  svg.appendChild(
    svgElement('line', { class: 'delta-zero', x1: pad, x2: width - pad, y1: y(0).toFixed(1), y2: y(0).toFixed(1) })
  );

  const cursor = svgElement('line', { class: 'race-cursor', y1: hillTop - 12, y2: gapBottom });
  svg.appendChild(cursor);

  const markers = [1, 2].map(number => {
    const marker = svgElement('g', { class: `race-marker race-marker-${number}` });
    marker.appendChild(
      number === 1
        ? svgElement('circle', { r: 8 })
        : svgElement('rect', { x: -7.5, y: -7.5, width: 15, height: 15, rx: 3 })
    );
    const label = svgElement('text', { 'text-anchor': 'middle', y: 3.5 });
    label.textContent = String(number);
    marker.appendChild(label);
    svg.appendChild(marker);
    return marker;
  });

  return {
    svg,
    move(positions) {
      markers.forEach((marker, k) => {
        const offset = k === 0 ? -10 : 10;
        marker.setAttribute('transform', `translate(${x(positions[k]).toFixed(1)} ${(roadAt(positions[k]) + offset).toFixed(1)})`);
      });
      const behind = x(Math.min(...positions)).toFixed(1);
      cursor.setAttribute('x1', behind);
      cursor.setAttribute('x2', behind);
    }
  };
}

function renderRace(race, title, row) {
  const section = document.getElementById('raceSection');
  const profile = raceGapProfile(race);
  const imperial = /mi|ft/i.test(row.distance);
  const rates = [row.rate_1, row.rate_2];

  const session = { frame: 0, clock: 0, playing: false, last: null };
  raceSession = session;

  const header = raceElement('div', 'race-header');
  // Segment names are free text, so they only ever go in as text.
  const heading = raceElement('h2', 'race-title', title);
  heading.id = 'raceTitle';
  heading.tabIndex = -1;
  const close = raceElement('button', 'race-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close the race');
  close.addEventListener('click', () => closeRace());
  header.append(heading, close);

  const gap = raceElement('div', 'race-gap');
  const leg = raceElement('div', 'race-leg');
  const stage = buildRaceStage(race, profile);

  const controls = raceElement('div', 'race-controls');
  const play = raceElement('button', 'btn text-xs py-1 px-3 race-play');
  play.type = 'button';

  const scrubber = raceElement('input', 'race-scrubber');
  scrubber.type = 'range';
  scrubber.min = '0';
  scrubber.max = String(race.duration);
  scrubber.step = '1';
  scrubber.setAttribute('aria-label', 'Race time');

  const clockText = raceElement('span', 'race-clock');

  const speed = raceElement('select', 'recent-select race-speed');
  speed.setAttribute('aria-label', 'Playback speed');
  RACE_SPEEDS.forEach(value => {
    const option = raceElement('option', '', `${value}×`);
    option.value = String(value);
    speed.appendChild(option);
  });
  speed.value = String(
    RACE_SPEEDS.find(value => race.duration / value <= RACE_WATCH_SECONDS) || RACE_SPEEDS[RACE_SPEEDS.length - 1]
  );
  controls.append(play, scrubber, clockText, speed);

  const riders = raceElement('div', 'race-riders');
  const readings = [1, 2].map(number => {
    const line = raceElement('div', 'race-rider');
    const badge = raceElement('span', `race-badge race-badge-${number}`, String(number));
    const value = raceElement('span', 'race-reading');
    line.append(badge, raceElement('span', 'race-name', getDisplayName(number)), value);
    riders.appendChild(line);
    return value;
  });

  const stretch = race.legs.some(({ measured }) => measured) ? raceDecisiveStretch(profile) : null;
  const decisive = stretch
    ? raceElement(
        'div',
        'race-decisive',
        `The gap moved most between ${raceDistanceText(stretch.from, imperial)} and ` +
          `${raceDistanceText(stretch.to, imperial)}: ${getDisplayName(stretch.change > 0 ? 2 : 1)} ` +
          `lost ${formatSecondsToTime(Math.round(Math.abs(stretch.change)))} there`
      )
    : null;

  const draw = () => {
    const now = raceAt(race, session.clock);
    const finished = session.clock >= race.duration;
    stage.move(now.positions);
    gap.textContent = raceGapText(now, finished, imperial);
    leg.textContent = race.legs.length > 1 ? now.leg.name : '';
    clockText.textContent = `${formatSecondsToTime(session.clock)} / ${formatSecondsToTime(race.duration)}`;
    scrubber.value = String(session.clock);
    // Every frame would have a screen reader talking over the whole race.
    if (!session.playing) scrubber.setAttribute('aria-valuetext', `${formatSecondsToTime(session.clock)}, ${gap.textContent}`);
    race.riders.forEach((rider, k) => {
      const { metresPerSecond, watts, heartrate } = riderReadings(rider, session.clock);
      readings[k].textContent =
        session.clock >= rider.finish
          ? `finished in ${formatSecondsToTime(rider.finish)}`
          : [
              formatRaceSpeed(metresPerSecond, rates[k]),
              watts === null ? null : `${Math.round(watts)} W`,
              heartrate === null ? null : `${Math.round(heartrate)} bpm`
            ]
              .filter(Boolean)
              .join(' · ');
    });
  };

  const setPlaying = playing => {
    session.playing = playing;
    session.last = null;
    play.textContent = playing ? 'Pause' : session.clock >= race.duration ? 'Replay' : 'Play';
    cancelAnimationFrame(session.frame);
    if (playing) session.frame = requestAnimationFrame(tick);
    draw();
  };

  const tick = timestamp => {
    if (raceSession !== session || !session.playing) return;
    // Capped, so coming back to a hidden tab resumes rather than jumps.
    const elapsed = session.last === null ? 0 : Math.min(0.25, (timestamp - session.last) / 1000);
    session.last = timestamp;
    session.clock = Math.min(race.duration, session.clock + elapsed * Number(speed.value));
    if (session.clock >= race.duration) {
      setPlaying(false);
      return;
    }
    draw();
    session.frame = requestAnimationFrame(tick);
  };

  play.addEventListener('click', () => {
    if (!session.playing && session.clock >= race.duration) session.clock = 0;
    setPlaying(!session.playing);
  });
  scrubber.addEventListener('input', () => {
    // The last step can fall short of a fractional finish.
    session.clock = Number(scrubber.value) > race.duration - 1 ? race.duration : Number(scrubber.value);
    setPlaying(false);
  });

  section.replaceChildren(header, gap, leg, stage.svg, controls, riders);
  if (decisive) section.appendChild(decisive);
  section.appendChild(raceElement('div', 'delta-chart-caption', `Lower chart: the gap along the course; above the line, ${getDisplayName(2)} is behind. ${raceNote(race)}`));
  section.classList.remove('hidden');

  // Someone who asked for less motion starts it themselves.
  const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  setPlaying(!still);
  if (section.scrollIntoView) section.scrollIntoView({ block: 'nearest' });
  heading.focus({ preventScroll: true });
}

/** The ▶ next to a segment's name. */
function raceButton(row) {
  const button = raceElement('button', 'race-start');
  button.type = 'button';
  button.setAttribute('aria-label', `Race ${row.name}`);
  button.title = 'Replay this segment as a race';
  const icon = svgElement('svg', { viewBox: '0 0 10 10', 'aria-hidden': 'true' });
  icon.appendChild(svgElement('path', { d: 'M2 1l7 4-7 4z' }));
  button.appendChild(icon);
  button.addEventListener('click', () => raceSegment(row));
  return button;
}
