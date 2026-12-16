// Background service worker for the Strava Segment Comparator extension.
//
// The popup talks to content scripts directly with request/response messaging,
// so the jobs here are cleaning up after a popup that went away mid-run, and
// the keyboard shortcut, which has no popup to run in.

// pickActivityTabPair, shared with the popup's Auto-Detect.
importScripts('utils.js');

chrome.runtime.onInstalled.addListener(() => {
  console.log('Strava Segment Comparator installed');
});

// Must match WORK_TABS_PORT in popup.js.
const WORK_TABS_PORT = 'workTabs';

/**
 * Close the background tabs a popup opened, if the popup goes away first.
 *
 * The popup opens a Strava tab when nothing it can use is open, and closes it
 * again in a `finally`. But a popup is destroyed the moment the user clicks
 * away, `finally` and all, so a tab opened half a minute into a PR lookup would
 * be left open for good. The popup keeps this side told which of its tabs are
 * still open, and a port disconnects when its page goes away, however that
 * happens.
 */
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== WORK_TABS_PORT) return;

  // Each message is the whole list, so a popup that reconnects after this
  // worker was stopped only has to send it again.
  let tabIds = [];
  port.onMessage.addListener(message => {
    if (message && Array.isArray(message.tabIds)) tabIds = message.tabIds;
  });

  port.onDisconnect.addListener(() => {
    tabIds.forEach(tabId => chrome.tabs.remove(tabId).catch(() => {}));
  });
});

/* ------------------------------------------------------------------ *
 * The keyboard shortcut
 * ------------------------------------------------------------------ */

// Must match the command in manifest.json.
const COMPARE_COMMAND = 'compare-recent-tabs';

const ACTIVITY_TAB_RE = /^https:\/\/www\.strava\.com\/activities\/(\d+)/;

/**
 * The page the shortcut opens: the comparison in a tab of its own, of the
 * activity tab you are on and the one you used before it, as Auto-Detect
 * would pick them. The ids go in the URL, so the tab can be reloaded or
 * bookmarked and compares the same two again.
 *
 * With fewer than two activity tabs open it still opens, with what it found,
 * and the page says what is missing: a shortcut that silently does nothing
 * reads as a broken one.
 *
 * `tab` is the tab the shortcut was pressed in. The host permission lets this
 * see the URLs of Strava tabs and nothing else.
 */
async function comparisonUrlForOpenTabs(tab) {
  const tabs = (await chrome.tabs.query({ url: 'https://www.strava.com/activities/*' })).filter(t =>
    ACTIVITY_TAB_RE.test(t.url || '')
  );
  const windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : null;
  const ids = pickActivityTabPair(tabs, windowId).map(t => t.url.match(ACTIVITY_TAB_RE)[1]);
  return chrome.runtime.getURL(`popup.html?view=tab&compare=${ids.join(',')}`);
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== COMPARE_COMMAND) return;
  const url = await comparisonUrlForOpenTabs(tab);
  // Next to the tab it was pressed in, so closing it lands back there.
  await chrome.tabs.create({ url, ...(tab && typeof tab.index === 'number' ? { index: tab.index + 1 } : {}) });
});
