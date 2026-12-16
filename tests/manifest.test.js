// The manifest is what users are asked to trust at install time, so the
// permission set is asserted rather than left to review.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

describe('manifest permissions', () => {
  it('asks for storage and nothing else', () => {
    // It shows no warning at install.
    expect(manifest.permissions).toEqual(['storage']);
  });

  it('adds nothing to Strava pages beyond the reading script', () => {
    expect(manifest.content_scripts).toEqual([
      { matches: ['https://www.strava.com/*'], js: ['extractor.js', 'content-script.js'] }
    ]);
  });

  it('does not ask for the tabs permission', () => {
    // "tabs" shows as "Read your browsing history" at install. The host
    // permission below already grants tab.url for strava.com tabs, which is
    // all auto-detection needs.
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.host_permissions).toEqual(['https://www.strava.com/*']);
  });
});

describe('the keyboard shortcut', () => {
  it('is declared with a suggested key and needs no permission', () => {
    // Must match COMPARE_COMMAND in background.js.
    const command = manifest.commands['compare-recent-tabs'];
    expect(command.suggested_key.default).toBe('Alt+Shift+C');
    expect(command.description).toMatch(/Strava activity tab/);
  });

  it('ships the helpers the service worker imports', () => {
    const background = readFileSync(join(root, 'background.js'), 'utf8');
    const build = readFileSync(join(root, 'scripts', 'build.mjs'), 'utf8');
    for (const [, name] of background.matchAll(/importScripts\('([^']+)'\)/g)) {
      expect(build).toContain(`"${name}"`);
    }
  });
});

describe('manifest version', () => {
  it('agrees with package.json', () => {
    const pad = version => [...version.split('.'), '0', '0'].slice(0, 3).join('.');
    expect(pad(manifest.version)).toBe(pad(pkg.version));
  });
});
