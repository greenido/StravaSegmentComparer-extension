// Loads background.js with a stubbed chrome API and plays the popup's side of
// the port, including going away mid-run.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let onConnect;
let onCommand;
let removed;
let created;
let openTabs;
const read = name => readFileSync(join(root, name), 'utf8');

/** A port as the service worker sees it, with the popup's end in our hands. */
function connect(name) {
  const listeners = { message: [], disconnect: [] };
  const port = {
    name,
    onMessage: { addListener: fn => listeners.message.push(fn) },
    onDisconnect: { addListener: fn => listeners.disconnect.push(fn) }
  };
  onConnect(port);

  return {
    send: message => listeners.message.forEach(fn => fn(message)),
    disconnect: () => listeners.disconnect.forEach(fn => fn())
  };
}

beforeEach(() => {
  removed = [];
  created = [];
  openTabs = [];
  globalThis.chrome = {
    runtime: {
      onInstalled: { addListener: () => {} },
      onConnect: { addListener: fn => (onConnect = fn) },
      getURL: path => `chrome-extension://abc/${path}`
    },
    commands: { onCommand: { addListener: fn => (onCommand = fn) } },
    tabs: {
      remove: async tabId => {
        removed.push(tabId);
      },
      // Matches the one pattern the worker asks for.
      query: async ({ url }) => (url === 'https://www.strava.com/activities/*' ? openTabs : []),
      create: async options => {
        created.push(options);
        return { id: 99 };
      }
    }
  };
  // As a classic service worker does: loads the script into this scope.
  globalThis.importScripts = (...names) => names.forEach(name => (0, eval)(read(name)));
  (0, eval)(read('background.js'));
});

describe('closing the tabs a popup left behind', () => {
  it('closes the tabs still open when the popup goes away', () => {
    const popup = connect('workTabs');
    popup.send({ tabIds: [41, 42] });

    popup.disconnect();

    expect(removed).toEqual([41, 42]);
  });

  it('leaves alone the tabs the popup closed itself', () => {
    const popup = connect('workTabs');
    popup.send({ tabIds: [41, 42] });
    popup.send({ tabIds: [42] });
    popup.send({ tabIds: [] });

    popup.disconnect();

    expect(removed).toEqual([]);
  });

  it('keeps each popup to its own tabs', () => {
    const popup = connect('workTabs');
    const tabView = connect('workTabs');
    popup.send({ tabIds: [41] });
    tabView.send({ tabIds: [51] });

    popup.disconnect();

    expect(removed).toEqual([41]);
  });

  it('ignores ports that are not for this', () => {
    const other = connect('somethingElse');
    other.send({ tabIds: [41] });

    other.disconnect();

    expect(removed).toEqual([]);
  });

  it('survives a tab that is already gone', async () => {
    chrome.tabs.remove = async () => {
      throw new Error('No tab with id: 41');
    };
    const popup = connect('workTabs');
    popup.send({ tabIds: [41] });

    expect(() => popup.disconnect()).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
});

describe('the keyboard shortcut', () => {
  const activityTab = (id, activityId, extra = {}) => ({
    id,
    windowId: 1,
    index: id,
    url: `https://www.strava.com/activities/${activityId}`,
    ...extra
  });

  it('opens the tab you are on and the one before it as a comparison', async () => {
    openTabs = [
      activityTab(1, '111', { lastAccessed: 100 }),
      activityTab(2, '222', { lastAccessed: 300 }),
      activityTab(3, '333', { lastAccessed: 200, active: true })
    ];

    await onCommand('compare-recent-tabs', openTabs[2]);

    // The one opened first is activity 1, as with Auto-Detect.
    expect(created).toEqual([
      { url: 'chrome-extension://abc/popup.html?view=tab&compare=222,333', index: 4 }
    ]);
  });

  it('still opens, with what it found, when fewer than two are open', async () => {
    // The page says what is missing; a shortcut that does nothing looks broken.
    openTabs = [activityTab(1, '111', { active: true })];

    await onCommand('compare-recent-tabs', openTabs[0]);

    expect(created[0].url).toBe('chrome-extension://abc/popup.html?view=tab&compare=111');
  });

  it('ignores Strava tabs that are not activities', async () => {
    openTabs = [
      activityTab(1, '111'),
      { id: 2, windowId: 1, url: 'https://www.strava.com/activities/new', active: true },
      activityTab(3, '333')
    ];

    await onCommand('compare-recent-tabs', openTabs[1]);

    expect(created[0].url).toBe('chrome-extension://abc/popup.html?view=tab&compare=111,333');
  });

  it('does nothing for a command it does not know', async () => {
    await onCommand('something-else', activityTab(1, '111'));
    expect(created).toEqual([]);
  });
});
