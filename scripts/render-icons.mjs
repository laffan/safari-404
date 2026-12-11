#!/usr/bin/env node
// Renders extension/images/icon.svg to the PNG sizes the manifest lists
// (and the Xcode packager turns into the app icon), with Chromium through
// Playwright: node scripts/render-icons.mjs
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'images');
const svg = await readFile(path.join(dir, 'icon.svg'), 'utf8');
const toolbar = await readFile(path.join(dir, 'toolbar-icon.svg'), 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const shot = async (markup, size, file) => {
  await page.setViewportSize({ width: size, height: size });
  const sized = markup.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);
  await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  await page.screenshot({ path: path.join(dir, file), omitBackground: true });
};
for (const size of [48, 64, 96, 128, 256, 512]) await shot(svg, size, `icon-${size}.png`);
for (const size of [16, 19, 32, 38]) await shot(toolbar, size, `toolbar-icon-${size}.png`);
await browser.close();
console.log('icons written to', path.relative(process.cwd(), dir));
