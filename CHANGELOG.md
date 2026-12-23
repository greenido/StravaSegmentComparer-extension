# Changelog

## Version 2.15 - Ghost race

### 🆕 Improvements

- **Ghost race**: ▶ next to a segment replays it as if both had started
  together, with a live gap, each rider's speed, power and heart rate, and the
  stretch where the gap moved most. Play, pause, scrub, and 1× to 256× speed
- **Race the whole ride**: the segments you share, end to end, leaving out
  overlaps so that no road is raced twice
- Second by second from Strava's own recordings, one request per activity.
  Where there is none, the race runs at average speeds and says so. No new
  permission, no GPS coordinates read, nothing stored

## Version 2.14 - Share it and rate it

### 🆕 Improvements

- **Share with friends**: the help panel links to the Chrome Web Store page,
  with Copy link, X, WhatsApp and Email buttons
- **Release notes**: the help panel links to the releases on GitHub
- **One rating request**: after your third comparison with segments in common,
  a small card asks once for a rating on the Chrome Web Store, opening the
  review page in a new tab. It never asks again, whatever you answer

### 🔧 Fixes and internals

- The build's missing-file check skips `mailto:` links, as it does web links

## Version 2.13 - Markdown, dark mode and a shortcut

### 🆕 Improvements

- **Copy as Markdown**: the table as you see it — the same columns, sort and
  filter — under the summary's headline, for Discord, forums and GitHub
- **Keyboard shortcut**: Alt+Shift+C on a Strava activity tab compares it with
  the activity tab you used before it, in a tab of its own. No new permission
- **Comparison links**: `popup.html?view=tab&compare=123,456` (up to five ids)
  compares those activities when it opens, so the shortcut's tab can be
  reloaded or bookmarked
- **Dark mode**: the popup and tab follow the system setting. The copied image
  stays light, since it is pasted into chats of either theme
- **The gap chart by position**: where Strava says where each segment sits in
  activity 1's ride, each bar covers that stretch, so long climbs are wide and
  the road between segments shows as a gap. Laps around other segments are
  drawn lighter, underneath. The image follows. Comparisons saved earlier keep
  equal-width bars
- **Power and heart rate for 3 to 5 activities**: "Show all columns" adds each
  activity's average power and heart rate and the difference from activity 1,
  sortable and in the CSV. Comparisons saved by 2.12 need comparing again

### 🔧 Fixes and internals

- **Removed the Compare button on Strava's pages** and the right-click "Pick
  this activity to compare" menu. Open the activities in tabs and use the
  popup, as before. The extension no longer draws anything on Strava's pages,
  and drops the `contextMenus` permission
- A segment name that starts with `=`, `+`, `-`, `@` or a tab is exported to
  the CSV with a leading `'`, so a spreadsheet shows it as text instead of
  running it as a formula. Anyone can name a public segment
- The CSV starts with a byte-order mark, so Excel reads accented names as
  UTF-8 instead of showing "CÃ´te"
- When Strava answers "too many requests" (HTTP 429), "Compare vs my PRs" and
  "My Activities Here" stop instead of asking for every remaining segment, and
  no longer retry the segment page, which sits behind the same limit. The
  status line says so, rather than suggesting you are signed out, and the next
  click asks only for what was not read
- A request to Strava that has not answered in 20 seconds is given up on with
  a reason, instead of leaving the buttons dimmed until the browser times out
- An activity that is not open in a tab is now parsed by the Strava tab that
  fetched it, not by the extension page, which stops Chrome logging a Content
  Security Policy error for each inline event handler in Strava's markup

## Version 2.12 - Group rides, fewer clicks

### 🆕 Improvements

- **Compare up to five activities**: "+ Add activity" adds fields for
  activities 3 to 5. With three or more, each is compared against activity 1
  on the segments all of them rode: a time and a diff per activity, and a
  summary ranking everyone by net gap with how many segments each was fastest
  on. Sorting, filtering, the CSV, Copy summary and Open in tab all work on
  it; power, heart rate, PRs and the image stay comparisons of two
- **Compare from Strava's own pages**: a "⇄ Compare…" button in the corner of
  every activity page. Click it on one activity, then on another, and the
  comparison opens in a tab with the first pick as activity 1. Right-clicking
  an activity link or page does the same, and the toolbar badge shows a pick
  is waiting. Adds the `contextMenus` permission, which shows no warning
- **Copy as image**: the summary — net gap, counts, where the gap opened up,
  biggest losses and gains — as a PNG on your clipboard, for a chat or club
  thread. Downloaded instead if the clipboard refuses it
- **Your PRs added up**: after "Compare vs my PRs", the summary says what your
  PRs on these segments add up to and how far activity 1 was from that. Also in
  the copied summary and the image
- **Recent comparisons**: the last ten pairs in a dropdown under the buttons;
  pick one to compare it again
- **A table that fits the popup**: the popup shows the times and the gaps —
  segment, both times, Time Diff, Time Diff % and Speed/Pace Diff. "Show all
  columns" adds the rest (speeds, power, heart rate, Form, VAM, PRs and your
  history), and the choice is remembered. Open in tab always shows every
  column. The CSV always has every column with data, whatever is on screen

### 🔧 Fixes and internals

- The URL fields and the table can no longer disagree in silence. Opening the
  popup still fills the fields from your open tabs, but if they are not the
  comparison restored underneath, the status line says so. ⇄ redoes a
  comparison only when the fields were that comparison, instead of comparing a
  different pair the other way round
- Auto-Detect picks the tab you are looking at and the one you used before it,
  instead of the two oldest activity tabs. Within the pair, the tab opened
  first is still activity 1, so a two-tab comparison reads as it always did
- The status line is announced to screen readers

## Version 2.11 - Polish

### 🔧 Fixes and internals

- The logo beside the title shows again: its padding was wider than the image,
  so the image had no room and only a blank gap was drawn
- A clearer one-line summary for the Chrome Web Store: "Compare two Strava
  activities segment by segment: see where you gained or lost time vs. a
  friend, an old ride or your PRs."
- Removed a CSS rule whose selector was invalid and so never applied, along
  with the classes that pointed at it. The popup looks and scrolls as before

## Version 2.10 - Clearer help

### 🆕 Improvements

- **Help control**: the header help icon is now a Strava-branded labeled chip
  that switches to Close when open, with matching panel styling so tips are
  easier to find and dismiss

## Version 2.9 - Fairer gaps, fewer surprises

### 🆕 New Features

- **Swap activities**: a ⇄ button between the URL fields swaps activity 1 and
  2. A comparison on screen is redone the other way round, so the table always
  matches the fields
- **Time Diff %**: each segment's time difference as a share of activity 1's
  time, so a short segment counts as much as a long one. Tinted and arrowed
  like the other deltas, sortable, and in the CSV. Comparisons saved by 2.8
  show it too
- **Copy summary**: puts the summary on the clipboard as plain text — who was
  faster and by how much, the counts, the biggest losses and gains — ready for
  a chat or club thread
- **Refresh my PRs**: reads your PRs and history from Strava again, skipping
  the day-long cache, so a PR set since the last lookup shows up. A segment
  that fails to refresh keeps the copy it had

### 🔧 Fixes and internals

- Background tabs opened to read an activity are closed even if you close the
  popup first. The service worker keeps the list and closes what is left
- A segment whose history could not be read (a rate limit, a network blip) is
  retried after 10 minutes instead of showing N/A for a day
- Two activities by the same athlete are labelled Activity 1 and Activity 2,
  instead of both columns carrying the same name
- Opening the popup without Strava tabs no longer shows a red error; clicking
  Auto-Detect still reports what it found
- The unmatched-segments list and the stats panels keep one order under the
  table after sorting or filtering
- A comparison, PR lookup and "My Activities Here" search run one at a time,
  and the buttons that start them are dimmed while one runs
- The README no longer lists the `tabs` permission removed in 2.7

## Version 2.8 - Your history, your form

### 🆕 New Features

- **Your history**: a "Your history" column showing where activity 1's effort
  ranks among all your efforts on that segment ("3rd of 12"), with a sparkline
  of your times oldest to newest and your best marked. It comes out of the same
  effort history that fills the PR columns, so "Compare vs my PRs" pays for
  both and no extra request is made
- **Form**: reads each time change against the heart-rate change behind it —
  Fitness, Effort, Even, Easier, Slower or Fading — with the sentence in the
  tooltip. Shown when both activities recorded heart rate
- **Where the gap opened up**: a bar per segment in course order in the summary,
  each the running total after it, so a ride lost on one climb looks different
  from one lost everywhere
- **Overlapping segments**: segments that sit inside another are marked *inside
  …* under their name, and the summary offers to leave them out so no stretch of
  road is counted twice. Depends on Strava exposing where each effort sits in
  the ride; the log says on each comparison whether it could
- **Open in tab**: takes the comparison out of the 800px popup into a
  full-width tab. It is the same page reading the same saved comparison, so
  nothing is fetched again. Column headers wrap onto several lines, so the whole
  table — all twenty columns — fits across a window about 1350px wide without
  scrolling sideways
- **Icon toolbar**: Export CSV, Compare vs my PRs, Open in tab and Clear are
  spaced icon buttons, each named in its tooltip and to screen readers
- **Filter by name**: narrows a long ride to the segments you are looking for,
  says how many of how many are showing, and the CSV follows what is on screen.
  The summary and the chart stay over the whole ride
- **Deltas are no longer colour alone**: every shaded delta carries an arrow as
  well, which also reads aloud. The CSV keeps the plain numbers
- **Activity stats fallback**: when the page markup yields no stats — a fetched
  page, a layout change, a language the text heuristics do not know — they are
  read from Strava's embedded activity data instead. The rendered page is still
  preferred, since it is already in the athlete's own units

### 🔧 Fixes and internals

- Segment history is written to storage as it is read, so closing the popup
  mid-run no longer throws the work away
- The `tabs` permission is gone — the host permission already covers reading the
  URL of a Strava tab, so installs no longer ask to "read your browsing history"
- The popup heading reads its version from the manifest, and the build refuses a
  bundle whose manifest and package.json versions disagree
- Removed a Tailwind toolchain that was installed and committed but never run,
  along with three files nothing referenced
- GitHub Actions runs the tests and the bundle check on every push and PR

## Version 2.7 - Your rides, your heart rate

### 🆕 New Features

- **My Activities Here**: fill in activity 1 only and click it. It reads
  activity 1's segments, looks up your effort history on each, and lists up to
  five of your other activities that share the most of them, with date and
  shared count. Click one to fill Activity 2 and compare. Works when activity 1
  is a friend's ride, too: it finds your rides on the same segments
- **Heart rate**: average HR per segment for both activities and the
  difference, shown when either recorded it. The difference is deliberately
  unshaded
- **VAM**: metres climbed per hour on segments averaging 3% or steeper, computed
  as distance × grade ÷ time (Strava fills in its own only for categorized
  climbs), with a shaded difference
- **Medals**: Strava's PR / 2nd / 3rd (and KOM) marker beside each effort's
  time. Not exported, so the CSV's time column stays a plain time
- **Grade** next to the distance under each segment name

### 🐛 Fixes

- **Runs could not be fetched**: Strava draws a run's segment table after the
  page loads, so a fetched run had no segments and the extension fell back to
  opening a tab. Segments are now read from Strava's inline efforts data, which
  is in the HTML for rides and runs alike
- **Stale Strava tabs**: after an extension update, open Strava tabs keep a
  disconnected content script until reloaded. Using one as the fetch proxy
  failed every PR lookup and cached the misses for a day; such tabs are now
  skipped
- Long table values no longer wrap onto two lines; the table scrolls sideways

### 🔧 Technical Changes

- `extractor.js` builds segments from the efforts data (raw times, heart rate,
  power, grade and medals) and falls back to the table only when that data is
  missing or has no times. Display strings are read as text through an inert
  `<template>`
- `hasSegments()` counts the efforts data as ready, so live pages no longer
  wait for a table; the content script's `MutationObserver` watches rows only
- The content script's `fetchSegmentPr` is now `fetchSegmentHistory` and also
  returns your 20 most recent activities on the segment
- One per-segment history cache (`segmentHistoryCache`) serves both "Compare vs
  my PRs" and "My Activities Here"; 2.6's `prCache` is removed on the next write
- The summary note now says that a segment inside another counts in both, which
  stays the intended behaviour

## Version 2.6.1 - PRs that load

### 🐛 Fixes

- **Compare vs my PRs always failed** with "These segments have no Strava
  segment id". The extractor looked for a `/segments/{id}` link in each row,
  which existed only in the test fixtures: Strava's rows carry just
  `data-segment-effort-id`. Segment ids are now read from the inline script
  that seeds the page's efforts list (`pageView.segmentEfforts().reset(…)`),
  which is present on the live page and in fetched HTML alike
- **Segments now really match by id**, as the README already claimed. Before
  this they silently fell back to matching by name, so a renamed segment did
  not pair up
- **PRs come from your effort history** (`/athlete/segments/{id}/history`,
  JSON) instead of scraping the segment page, which is now only the fallback.
  When the fallback is used, the activity log says so once, with the reason
- **Segment distance** under each name was always blank on real pages: it lives
  in the stats line under the name, not in its own cell
- An effort link (`/activities/{a}/segments/{effort}`) could be read as a
  segment id, which would have fetched the PR of an unrelated segment
- "Found your PR for N of M segments" counted laps in N but not in M
- A comparison saved by 2.6 has no segment ids; the PR button now says to run
  the comparison again instead of reporting a dead end

### 🔧 Technical Changes

- `content-script.js` fetches through one allowlist of paths, and its
  signed-out check compares the final URL's path instead of pattern-matching
  the whole URL, query string included
- New `tests/content-script.test.js` covers the history-then-page fallback,
  signed-out handling and the path allowlist

## Version 2.6 - Where the time went

### 🆕 New Features

- **Summary strip**: above the table, a headline showing the net gap, how many
  segments each athlete won, and the three biggest losses and gains by name.
  The question you opened the popup to answer is now the first thing on screen
- **Sortable columns**: click any header to sort by it, click again to reverse.
  Rows with no value for that column always sink to the bottom rather than
  ranking as "fastest", ties keep course order, and the CSV export follows
  whatever sort is on screen. The default is still activity 1's page order,
  which is course order
- **Power columns**: average power per segment for both activities plus the
  delta. Power was already being scraped and thrown away. The columns only
  appear when at least one activity recorded power, so runs are unaffected
- **Segment distance**: shown under the segment name, since it is context for
  the row rather than something to compare
- **Compare vs my PRs**: fetches your personal record for each matched segment
  from its Strava page and adds "Your PR" and "vs PR" columns. Results are
  cached for 24 hours, fetched three at a time, and capped at 60 segments per
  click. A segment whose PR cannot be read shows N/A — never a fabricated zero

### 🔧 Technical Changes

- The table is now generated from a single column model, so header text, cell
  contents and CSV output cannot drift apart, and conditional columns are one
  `when` predicate rather than three parallel edits
- `content-script.js` gained `fetchSegmentPr`, which fetches and parses the
  segment page in the content script so only the PR crosses the message
  boundary instead of a megabyte of HTML
- Path validation on the content script's fetch helper: it will only request
  `/activities/{id}` and `/segments/{id}`
- The background-tab ping loop moved into `waitForContentScript`, now shared by
  activity extraction and `withProxyTab`
- Segment distance and power fall back to matching cell contents when Strava
  drops the `.distance` / `.power` classes. The distance fallback deliberately
  accepts only km/mi, because the elevation column is the other m/ft value in
  the same row

### 🧪 Testing

- 94 tests, up from 46: summary maths, sort ordering and missing-value
  handling, power and distance parsing, PR pairing, PR extraction across four
  markup shapes, and an integration test that drives the PR fetch end to end
  including a mid-flight failure and the cache

## Version 2.4 - Reliability, correctness and cleanup

### 🐛 Bug Fixes

- **Speed deltas across unit systems**: speeds were parsed as bare numbers, so comparing an athlete on mph against one on km/h silently subtracted incompatible values and labelled the result `km/h`. Units are now parsed and normalized, and the delta is reported in activity 1's unit
- **Runs produced empty speed columns**: the segment table for a run shows pace (`5:32 /km`), which no selector matched, so every run row fell back to `N/A` and rendered a meaningless `0.0 km/h` delta. Pace is now parsed and compared, and the columns are labelled *Pace* instead of *Speed*
- **Repeated segments were dropped**: segments were keyed by name in a `Map`, so riding the same segment twice kept only the last effort and paired efforts arbitrarily. Matching now keys on Strava's segment ID plus an occurrence index
- **Renamed segments stopped matching**: name equality meant any difference in punctuation or whitespace dropped the pair. Segment ID is now authoritative, with the name only as a fallback
- **Delta shading was meaningless**: the tint intensity was computed by stripping non-digits from the formatted label, so `2:05` became the number `2.05` and a two-minute gap shaded lighter than a five-second one. Shading now scales on the real delta
- **Missing times counted as zero**: an unparseable time became `0`, producing large fake deltas. Missing values are now `null` and render as `N/A`
- **Leaked timers and cross-talk**: the fetch path never cleared its timeouts, closed already-closed tabs, and could resolve one activity's request with the other's data. Messaging is now request/response with no shared broadcast channel

### 🔒 Security

- Segment names and log messages are page-controlled text and were being written with `innerHTML`. All rendering now goes through `textContent` / `createElement`
- Segment links are validated against `https://www.strava.com` before being used as an `href`
- Removed `web_accessible_resources`, which exposed extension files to every site

### ⚡ Reliability

- Activity data is now read by the cheapest route available: directly from a tab that already has the activity open, else by fetching the HTML from within an existing strava.com tab, else by opening a background tab
- The fixed 3-second wait before extraction is gone. The content script waits for the segments table with a `MutationObserver`, and the popup polls the tab until the content script answers
- Background tabs are always closed, including when extraction fails

### 🆕 Improvements

- Segments present in only one activity are listed in a collapsible section instead of being silently discarded
- All storage moved to `chrome.storage.local`; `Clear` no longer reloads the popup
- CSV export quotes every field

### 🧹 Cleanup

- Removed `lib/simple-datatables.*` (~140 KB loaded on every popup open, unused) and its dead CSS rules
- Removed `popup.css`, which was never linked from `popup.html`
- Removed dead helpers: `getTimeDiffClass`, `getSpeedDiffClass`, `buildStatsMap`, `lookup`, `sanitize`, and the unused `dataTable` global
- DOM reading moved into `extractor.js`, shared by the content script and the popup
- Activity stats extraction no longer re-reads the same text once per ancestor element
- Version strings in `manifest.json` and `popup.html` now agree

### 🧪 Testing

- Added Vitest with 46 tests: unit coverage for parsing and matching, DOM coverage for extraction, and an integration test that drives the real popup in jsdom
- `npm test` runs the suite (it previously exited 1 by design)

## Version 2.2 - Help System Enhancement

### 🆕 New Features
- **Help Icon**: Added a help icon (❓) in the top-right corner of the popup
- **Collapsible Help Section**: Tips and instructions are now hidden by default and shown only when the help icon is clicked
- **Interactive Help Button**: Help icon changes appearance when active and provides visual feedback
- **Improved UX**: Cleaner interface with help content accessible on-demand

### 🎨 UI/UX Improvements
- Moved tip text from always-visible to on-demand help section
- Added smooth transitions for help section show/hide
- Enhanced help content with step-by-step instructions
- Added visual feedback for help button states (hover, active)
- Improved header layout with help icon positioned in top-right corner

### 🔧 Technical Changes
- Added `toggleHelpSection()` function to handle help visibility
- Enhanced CSS with `.help-icon` styles and `.active` state
- Added transition animations for smooth help section appearance
- Updated DOM structure to accommodate help icon in header

## Version 2.1 - Auto-Detection Feature

### 🆕 New Features
- **Auto-Detection of Open Strava Activity Tabs**: The extension now automatically scans all open browser tabs to find Strava activity pages and populates the input fields automatically
- **Auto-Detect Button**: Added a manual "Auto-Detect" button to re-scan tabs on demand
- **Enhanced Status Messages**: Added emoji-enhanced status messages with better visual feedback
- **Detailed Tab Logging**: Activity logs now show detailed information about detected tabs

### 🔧 Technical Changes
- Added `"tabs"` permission to `manifest.json` to enable querying all browser tabs
- Created `autoPopulateActivityUrls()` function that:
  - Queries all open tabs using `chrome.tabs.query({})`
  - Filters tabs matching Strava activity URL pattern (`/https:\/\/www\.strava\.com\/activities\/\d+/`)
  - Sorts tabs by ID for consistent ordering (oldest tabs first)
  - Populates the first two detected activity URLs
  - Saves detected URLs to Chrome storage
- Modified popup initialization to run auto-detection after loading saved URLs
- Added event listener for the new "Auto-Detect" button

### 🎨 UI/UX Improvements
- Updated input field placeholders to indicate auto-detection capability
- Added informational tip text explaining the auto-detection feature
- Enhanced status messages with emojis for better visual feedback
- Improved activity logs with more detailed information about the detection process

### 📝 Documentation Updates
- Updated README.md with new auto-detection usage instructions
- Added "Quick Start" section for auto-detection workflow
- Created test documentation file (`test-auto-detect.html`)
- Updated feature list to highlight auto-detection capability

### 🔄 Workflow Changes
1. **Previous workflow**: User manually enters two Strava activity URLs
2. **New workflow**: 
   - User opens 2 Strava activity pages in separate tabs
   - Extension automatically detects and populates URLs when popup opens
   - User can click "Auto-Detect" to re-scan if needed
   - Fallback to manual entry if no tabs are detected

### 🛡️ Privacy & Security
- Extension only accesses tab URLs for detection purposes
- No external data transmission
- Maintains existing privacy standards
- Tab access is limited to URL pattern matching

### 🧪 Testing
- All JavaScript files pass syntax validation
- Auto-detection works with multiple tab scenarios:
  - 0 tabs: Shows message to open Strava activities
  - 1 tab: Populates first field, prompts for second
  - 2+ tabs: Populates both fields, uses first two found
- Maintains backward compatibility with manual URL entry 