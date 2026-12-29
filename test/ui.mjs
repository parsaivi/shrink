// Clicks through Shrink the way a person does, then checks the saved file.
//   node ui.mjs web                         the web page, in the installed Chrome (BROWSER=firefox|webkit to change)
//   node ui.mjs desktop <program> [args]    the Windows or Ubuntu app
// FILES="a.mkv|b.mkv" uses other videos. LIMIT=2 MINUTES=0.5 SHOTS=folder PICTURE=640x360
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import * as pw from 'playwright-core';

const [kind, program, ...programArgs] = process.argv.slice(2);
const here = import.meta.dirname, tool = n => process.env.FFMPEG_DIR ? path.join(process.env.FFMPEG_DIR, n) : n;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink test ')), shots = process.env.SHOTS;
const limit = Number(process.env.LIMIT ?? 1), minutes = Number(process.env.MINUTES ?? 0.3);
if (shots) fs.mkdirSync(shots, { recursive: true });

function testVideos() {
  return [['one', 'mkv', 15, 440], ["it's two", 'mp4', 12, 660]].map(([name, ext, seconds, tone]) => {
    const file = path.join(dir, `${name}.${ext}`);
    execFileSync(tool('ffmpeg'), ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${process.env.PICTURE ?? '1920x1080'}:r=60:d=${seconds}`, '-f', 'lavfi', '-i', `sine=f=${tone}:r=${ext === 'mp4' ? 44100 : 48000}:d=${seconds}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
    return file;
  });
}
const files = process.env.FILES?.split('|') ?? testVideos();

let page, close;
if (kind === 'web') {
  const root = path.join(here, '../web'), types = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html', png: 'image/png', wasm: 'application/wasm' };
  const asked = {};
  const server = http.createServer((q, a) => {
    asked[q.url] = (asked[q.url] ?? 0) + 1;
    const f = path.join(root, q.url === '/' ? 'index.html' : decodeURIComponent(q.url));
    fs.readFile(f, (e, d) => { a.writeHead(e ? 404 : 200, { 'content-type': types[f.split('.').pop()] ?? 'text/plain' }); a.end(d); });
  }).listen(0);
  const name = process.env.BROWSER ?? 'chromium';
  const browser = await pw[name].launch(name === 'chromium' ? { channel: 'chrome' } : {});
  page = await browser.newPage({ viewport: { width: 1000, height: 820 }, colorScheme: process.env.SCHEME ?? 'light' });
  close = async () => { server.close(); await browser.close(); return Object.entries(asked).filter(([f, n]) => n > 1 && !f.endsWith('.png')).map(([f]) => f); };
  page.on('console', m => console.log('  page:', m.text())); page.on('pageerror', e => console.log('  page error:', e.message));
  await page.addInitScript(() => { globalThis.SHRINK_LOG = true; });
  await page.goto(`http://localhost:${server.address().port}/`);
} else {
  const app = await pw._electron.launch({ executablePath: path.resolve(program), args: programArgs, timeout: 60000 });
  page = await app.firstWindow(); close = () => app.close();
  page.on('console', m => console.log('  page:', m.text())); page.on('pageerror', e => console.log('  page error:', e.message));
}
const shot = async n => { if (shots) await page.screenshot({ path: path.join(shots, `${kind}-${n}.png`) }); };
const fail = async text => { await shot('fail'); console.error('FAILED:', text); await close(); process.exit(1); };
page.setDefaultTimeout(Number(process.env.WAIT ?? 60) * 1000);

await page.waitForSelector('body[data-ready=yes]');
await shot('1-empty');
await page.setInputFiles('#picker', files);
await page.waitForFunction(n => document.querySelectorAll('.clip').length === n, files.length).catch(() => fail('the videos did not open'));
const type = async (box, text) => { await box.fill(text); await box.press('Enter'); };
if (files.length > 1 && !process.env.WHOLE) {
  await type(page.locator('.clip input.end').first(), '0:12');
  await type(page.locator('.clip input.start').nth(1), '0:02');
}
await page.click('[data-mb=other]'); await type(page.locator('#custom'), String(limit));
if (minutes) await page.fill('#minutes', String(minutes));
const t0 = Date.now();
await page.waitForFunction(() => !/Checking/.test(document.querySelector('#message').textContent)).catch(() => fail('the size check did not finish'));
const checked = (Date.now() - t0) / 1000, message = await page.textContent('#message'), now = await page.textContent('#now');
const room = await page.evaluate(() => { const c = document.querySelector('#clips'); return [c.scrollWidth - c.clientWidth, c.scrollHeight - c.clientHeight, document.documentElement.scrollWidth - innerWidth]; });
if (files.length < 3 && room.some(x => x > 0)) await fail(`something needs a scrollbar: ${room}`);
await page.click('#play'); await page.waitForTimeout(1200);
const moved = await page.evaluate(() => { const v = document.querySelector('video'); return { t: v.currentTime, w: v.videoWidth, playing: document.body.classList.contains('playing') }; });
await page.click('#play');
await shot('2-edit');
const wanted = await page.evaluate(() => document.querySelector('#now').textContent.split(' ')[0].split(':').reduce((n, x) => n * 60 + Number(x), 0));

const t1 = Date.now(), saved = path.join(dir, 'result.mp4');
const download = kind === 'web' ? page.waitForEvent('download', { timeout: Number(process.env.WAIT ?? 170) * 1000 }).catch(() => {}) : null;
await page.click('#save'); await page.waitForTimeout(1500); await shot('3-saving');
await page.waitForSelector('#done:not([hidden])', { timeout: Number(process.env.WAIT ?? 170) * 1000 }).catch(async () => fail(await page.textContent('#problem-text')));
const took = (Date.now() - t1) / 1000;
await shot('4-done');
let out = saved;
if (download) await (await download).saveAs(saved);
else out = path.join(path.dirname(files[0]), (await page.textContent('#where')).replace(/, was [^,]*$/, ''));

const info = JSON.parse(execFileSync(tool('ffprobe'), ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', out]));
const v = info.streams.find(s => s.codec_type === 'video'), a = info.streams.find(s => s.codec_type === 'audio'), bytes = fs.statSync(out).size;
console.log(JSON.stringify({ now, message, checked, took, video: moved, saved: await page.textContent('#saved'), bytes, seconds: Number(info.format.duration), picture: `${v.codec_name} ${v.profile} ${v.width}x${v.height} ${v.avg_frame_rate}`, sound: a && `${a.codec_name} ${a.sample_rate} ${a.channels}ch ${a.duration}` }, null, 1));
execFileSync(tool('ffmpeg'), ['-v', 'error', '-xerror', '-i', out, '-f', 'null', '-']);   // every frame decodes
if (process.env.KEEP) fs.copyFileSync(out, process.env.KEEP);
if (bytes > limit * 1e6) await fail(`${bytes} bytes is over ${limit} MB`);
if (Math.abs(info.format.duration - wanted) > 1) await fail(`${info.format.duration}s long, expected about ${wanted}s`);
if (!a) await fail('no sound');
const plays = kind !== 'web' || !process.env.BROWSER || process.env.BROWSER === 'chromium';   // the test builds of the others lack H.264
if (plays && !(moved.playing && moved.t > 0.3 && moved.w)) await fail('the video did not play');
const again = await close();
if (again?.length) { console.error('FAILED: the page loaded these more than once, which is slow on a real connection:', again.join(', ')); process.exit(1); }
fs.rmSync(dir, { recursive: true, force: true });
console.log('PASSED', kind);
