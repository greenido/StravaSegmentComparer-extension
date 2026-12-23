/**
 * Content script for strava.com.
 *
 * All of it request/response — the popup asks, we answer. There is no
 * broadcasting, so two concurrent extractions can never be confused for one
 * another.
 *
 *   extractSegmentData  -> extract from this live page
 *   fetchActivityData   -> same-origin fetch of another activity, parsed here so
 *                          the popup gets its data without opening a tab
 *   fetchSegmentHistory -> same-origin fetch of your effort history on a
 *                          segment (or, failing that, its page), reduced here
 *                          to your PR and your recent activities there
 *   fetchActivityStreams -> same-origin fetch of an activity's recording, for
 *                          the ghost race
 *
 * Depends on extractor.js, loaded first by the manifest.
 */

const SEGMENT_WAIT_TIMEOUT_MS = 15000;

/**
 * Resolve once the segments table exists, or after `timeoutMs`.
 *
 * Strava renders segments after the initial paint, so a fixed sleep is either
 * too short (flaky) or too long (slow). Observing the DOM is both.
 */
function waitForSegments(timeoutMs = SEGMENT_WAIT_TIMEOUT_MS) {
  if (hasSegments(document)) return Promise.resolve(true);

  return new Promise(resolve => {
    let settled = false;

    const finish = found => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(found);
    };

    // The efforts data was already checked above and does not arrive later,
    // so from here on only the table is worth watching for.
    const observer = new MutationObserver(() => {
      if (findSegmentRows(document).length) finish(true);
    });

    const timer = setTimeout(() => finish(false), timeoutMs);

    observer.observe(document.documentElement, { childList: true, subtree: true });

    // The table may have appeared between the initial check and observe().
    if (findSegmentRows(document).length) finish(true);
  });
}

async function handleExtract() {
  await waitForSegments();
  return extractActivityData(document, window.location.href);
}

// Every path this script will fetch. Ids arrive in messages, so they are
// checked here rather than trusted.
const FETCHABLE_PATHS = [
  /^\/activities\/\d+$/,
  /^\/activities\/\d+\/streams$/,
  /^\/segments\/\d+$/,
  /^\/athlete\/segments\/\d+\/history$/
];

// How long one request to Strava may take, body included. Without a limit a
// stalled connection holds the popup's run, and every button with it, until
// the browser gives up minutes later.
const FETCH_TIMEOUT_MS = 20000;

/** Strava said "too many requests". Asking again, or elsewhere, only adds to it. */
class RateLimitedError extends Error {
  constructor() {
    super('Strava is limiting requests (HTTP 429)');
    this.rateLimited = true;
  }
}

/**
 * Fetch from Strava within the page's own origin so the session cookie is
 * sent, and read the body `as` 'text' or 'json'. Checking the final URL guards
 * against a silent redirect to the login page being read as if it were the
 * thing we asked for.
 */
async function fetchFromStrava(path, { headers = {}, as = 'text', query = '' } = {}) {
  if (!FETCHABLE_PATHS.some(re => re.test(path))) {
    throw new Error(`Refusing to fetch ${path}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(`https://www.strava.com${path}${query}`, {
      credentials: 'include',
      redirect: 'follow',
      headers,
      signal: controller.signal
    });

    if (response.status === 429) throw new RateLimitedError();
    if (!response.ok) {
      throw new Error(`Strava returned HTTP ${response.status}`);
    }
    if (!new URL(response.url).pathname.startsWith(path)) {
      throw new Error('Redirected away from the requested page (not signed in?)');
    }

    return await (as === 'json' ? response.json() : response.text());
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Strava did not answer within ${FETCH_TIMEOUT_MS / 1000} s`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parsed here rather than in the popup: DOMParser in an extension page checks
 * Strava's inline event handlers against the extension's CSP and logs a
 * violation for each one, though nothing ever runs.
 */
async function handleFetchActivityData(activityId) {
  const html = await fetchFromStrava(`/activities/${activityId}`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return extractActivityData(doc, `https://www.strava.com/activities/${activityId}`);
}

/**
 * The signed-in athlete's PR on a segment and their recent activities on it,
 * reduced here so a large response never has to cross the message boundary.
 *
 * The effort history is JSON and exact, so it comes first. The segment page is
 * the fallback for when that endpoint fails or changes shape; it has the PR
 * but not the activities, so `recent` is null then, and the reason is passed
 * back so the popup can log it. An empty history is an answer ("no PR"), not
 * a failure, so it does not trigger the fallback.
 *
 * `times` is every effort on the segment as a plain time, which the popup draws
 * as a progression. It comes from the same response as the PR, so it costs
 * nothing extra, and it is absent when only the segment page could be read.
 *
 * @returns {Promise<{pr: {time: string}|null, recent: Array|null, times: Array|null, effortCount: number|null, historyError?: string}>}
 */
async function handleFetchSegmentHistory(segmentId) {
  let historyError;
  try {
    const history = await fetchFromStrava(`/athlete/segments/${segmentId}/history`, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      as: 'json'
    });
    if (Array.isArray(history && history.efforts)) {
      const { times, total } = effortTimesFromHistory(history);
      return {
        pr: personalRecordFromHistory(history),
        recent: recentActivitiesFromHistory(history),
        times,
        effortCount: total
      };
    }
    historyError = 'unrecognised response';
  } catch (error) {
    // The segment page is served by the same limiter, so trying it would be
    // one more refused request.
    if (error.rateLimited) throw error;
    historyError = error.message;
  }

  // Validates the id again, so a refused id still fails here.
  const html = await fetchFromStrava(`/segments/${segmentId}`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return { pr: extractSegmentPersonalRecord(doc), recent: null, times: null, effortCount: null, historyError };
}

/** An activity's recording: time, distance and whatever else a race can show. */
async function handleFetchActivityStreams(activityId) {
  const json = await fetchFromStrava(`/activities/${activityId}/streams`, {
    query: streamsQuery(),
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    as: 'json'
  });
  return readStreams(json);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'extractSegmentData') {
    handleExtract()
      .then(data => sendResponse({ ok: true, data }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (request.action === 'fetchActivityData') {
    handleFetchActivityData(request.activityId)
      .then(data => sendResponse({ ok: true, data }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (request.action === 'fetchSegmentHistory') {
    handleFetchSegmentHistory(request.segmentId)
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error =>
        sendResponse({ ok: false, error: error.message, ...(error.rateLimited && { rateLimited: true }) })
      );
    return true;
  }

  if (request.action === 'fetchActivityStreams') {
    handleFetchActivityStreams(request.activityId)
      .then(data => sendResponse({ ok: true, data }))
      .catch(error =>
        sendResponse({ ok: false, error: error.message, ...(error.rateLimited && { rateLimited: true }) })
      );
    return true;
  }

  if (request.action === 'ping') {
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
