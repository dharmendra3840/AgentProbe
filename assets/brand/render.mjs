/**
 * Renders the brand SVGs in ./mark.mjs to the PNG assets Expo uses, through
 * headless Chrome (no image libraries needed).
 *
 *   node assets/brand/render.mjs [path-to-chrome]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  adaptiveForegroundSvg,
  faviconSvg,
  iconSvg,
  monochromeSvg,
  splashSvg,
  tileSvg,
} from './mark.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const images = resolve(here, '..', 'images');
const chromePath =
  process.argv[2] ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const OUTPUTS = [
  { file: 'icon.png', size: 1024, svg: iconSvg() },
  { file: 'android-icon-foreground.png', size: 512, svg: adaptiveForegroundSvg() },
  { file: 'android-icon-monochrome.png', size: 432, svg: monochromeSvg() },
  { file: 'splash-icon.png', size: 512, svg: splashSvg() },
  { file: 'favicon.png', size: 48, svg: faviconSvg() },
];

// Plain SVG files too, for docs, the README and anywhere else.
writeFileSync(join(here, 'icon.svg'), iconSvg());
writeFileSync(join(here, 'mark-tile.svg'), tileSvg(1024));

const port = 9341;
const profile = mkdtempSync(join(tmpdir(), 'agentprobe-brand-'));
const chrome = spawn(
  chromePath,
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let socket;
for (let i = 0; i < 50 && !socket; i++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (page) socket = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
  if (!socket) await sleep(200);
}
await new Promise((r) => socket.addEventListener('open', r, { once: true }));

let id = 0;
const pending = new Map();
socket.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const i = ++id;
    pending.set(i, resolve);
    socket.send(JSON.stringify({ id: i, method, params }));
  });

await send('Page.enable');
await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

for (const out of OUTPUTS) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: out.size,
    height: out.size,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const html = `<!doctype html><html><style>html,body{margin:0;overflow:hidden;background:transparent}svg{display:block}</style><body>${out.svg.replace(
    'width="1024" height="1024"',
    `width="${out.size}" height="${out.size}"`,
  )}</body></html>`;
  await send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(html).toString('base64')}` });
  await sleep(400);
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: out.size, height: out.size, scale: 1 },
  });
  writeFileSync(join(images, out.file), Buffer.from(data, 'base64'));
  console.log(`wrote assets/images/${out.file} (${out.size}px)`);
}

socket.close();
chrome.kill();
await sleep(300);
rmSync(profile, { recursive: true, force: true });
