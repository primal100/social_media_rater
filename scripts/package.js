#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency cross-browser packager for Feed Guard.
 *
 * Outputs in dist/:
 *   - dist/chromium/               Unpacked MV3 for Chrome, Edge, Mises, Quetta, Orion, Safari converter
 *   - dist/feed-guard-chromium.zip Packaged MV3 zip for Chromium mobile browsers & store uploads
 *   - dist/firefox/                Unpacked MV3 for Firefox Desktop & Firefox for Android
 *   - dist/feed-guard-firefox.xpi  Packaged MV3 .xpi for Firefox Desktop & Firefox for Android
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CHROMIUM_DIR = path.join(DIST, 'chromium');
const FIREFOX_DIR = path.join(DIST, 'firefox');

const EXTENSION_PATHS = [
  'icons',
  'src/shared/constants.js',
  'src/shared/scoring.js',
  'src/background.js',
  'src/content.js',
  'src/content.css',
  'src/popup.html',
  'src/popup.css',
  'src/popup.js'
];

const FIREFOX_GECKO_ID = 'feed-guard@local';

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function buildChromiumManifest(baseManifest) {
  const manifest = structuredClone(baseManifest);
  manifest.permissions = (manifest.permissions || []).filter((p) => p !== 'offscreen');
  return manifest;
}

function buildFirefoxManifest(baseManifest) {
  const manifest = buildChromiumManifest(baseManifest);
  manifest.background = {
    scripts: [
      'src/shared/constants.js',
      'src/shared/scoring.js',
      'src/background.js'
    ]
  };
  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_GECKO_ID,
      strict_min_version: '121.0',
      data_collection_permissions: {
        required: ['websiteContent']
      }
    },
    gecko_android: {
      strict_min_version: '121.0'
    }
  };
  return manifest;
}

function createZipArchive(sourceDir, outFile) {
  if (fs.existsSync(outFile)) {
    fs.rmSync(outFile);
  }
  try {
    execFileSync('zip', ['-r', '-q', outFile, '.'], { cwd: sourceDir });
    return true;
  } catch (err) {
    console.warn(`Warning: could not create archive ${path.basename(outFile)} (${err.message}).`);
    return false;
  }
}

function stageTarget(targetDir, manifestObj) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  for (const rel of EXTENSION_PATHS) {
    const absSrc = path.join(ROOT, rel);
    const absDest = path.join(targetDir, rel);
    copyRecursive(absSrc, absDest);
  }

  fs.writeFileSync(
    path.join(targetDir, 'manifest.json'),
    JSON.stringify(manifestObj, null, 2) + '\n',
    'utf8'
  );
}

function main() {
  const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

  fs.mkdirSync(DIST, { recursive: true });

  const chromiumManifest = buildChromiumManifest(baseManifest);
  const firefoxManifest = buildFirefoxManifest(baseManifest);

  stageTarget(CHROMIUM_DIR, chromiumManifest);
  stageTarget(FIREFOX_DIR, firefoxManifest);

  const chromeZip = path.join(DIST, 'feed-guard-chromium.zip');
  const firefoxXpi = path.join(DIST, 'feed-guard-firefox.xpi');

  const zippedChrome = createZipArchive(CHROMIUM_DIR, chromeZip);
  const zippedFirefox = createZipArchive(FIREFOX_DIR, firefoxXpi);

  console.log('Built cross-browser extension packages:');
  console.log(`  Chromium (Chrome/Edge/Mises/Quetta/Orion/Safari): ${path.relative(ROOT, CHROMIUM_DIR)}`);
  if (zippedChrome) {
    console.log(`  Chromium archive: ${path.relative(ROOT, chromeZip)}`);
  }
  console.log(`  Firefox (Desktop & Android): ${path.relative(ROOT, FIREFOX_DIR)}`);
  if (zippedFirefox) {
    console.log(`  Firefox package:  ${path.relative(ROOT, firefoxXpi)}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  buildChromiumManifest,
  buildFirefoxManifest
};
