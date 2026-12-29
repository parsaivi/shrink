// Runs ffmpeg for the Windows and Ubuntu apps. Same steps as Sources/Shrink/Engine.swift.
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as R from './ui/recipe.js';
import * as C from './ui/commands.js';

const children = new Set(), folders = new Set();
let toolFolder = '', downloads = os.homedir();
export function setup(options) { toolFolder = options.toolFolder; downloads = options.downloads; }

function run(tool, args, { signal, onTime, cwd, binary } = {}) {
  return new Promise((done, fail) => {
    signal?.throwIfAborted();
    const lib = path.join(toolFolder, 'lib'), env = { ...process.env, ...(process.platform === 'linux' && toolFolder ? { LD_LIBRARY_PATH: lib } : {}) };
    const child = spawn(path.join(toolFolder, toolFolder ? 'bin' : '', tool), args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; let err = '', rest = '';
    const stop = () => child.kill('SIGKILL');
    children.add(child); signal?.addEventListener('abort', stop);
    child.stdout.on('data', d => {
      if (!onTime) return out.push(d);
      const lines = (rest + d).split('\n'); rest = lines.pop();
      for (const l of lines) { const m = l.match(/^out_time_us=(\d+)/); if (m) onTime(m[1] / 1e6); }
    });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    child.on('error', e => { children.delete(child); fail(new Error(`Could not start ${tool}: ${e.message}`)); });
    child.on('close', code => {
      children.delete(child); signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return fail(signal.reason);
      if (code) return fail(new Error('ffmpeg could not finish.\n' + err.trim().split('\n').slice(-4).join('\n')));
      done(binary ? Buffer.concat(out) : Buffer.concat(out).toString());
    });
  });
}

function tempFolder() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'shrink-')); folders.add(d); return d; }
function remove(d) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); folders.delete(d); } catch {} }
export function quit() { for (const c of children) c.kill('SIGKILL'); for (const d of folders) remove(d); }

const pathOf = info => info.path;

async function read(file) {
  let json;
  try { json = JSON.parse(await run('ffprobe', C.probe(file))); } catch (e) {
    if (/Could not start/.test(e.message)) throw e;
    throw C.cantOpen(path.basename(file));
  }
  return { path: file, url: pathToFileURL(file).href, ...C.readProbe(json, path.basename(file), fs.statSync(file).size) };
}
export const open = file => read(file);

export async function thumb(info, time) {
  const png = await run('ffmpeg', C.thumb(info, info.path, time, ['-c:v', 'png', '-f', 'image2pipe', '-']), { binary: true });
  return 'data:image/png;base64,' + png.toString('base64');
}

// For videos the built-in player can't show.
export async function playable(info) {
  const file = path.join(tempFolder(), 'preview.mp4');
  await run('ffmpeg', ['-v', 'error', '-y', '-i', info.path, '-map', `0:${info.videoStream}`, '-map', '0:a:0?', '-vf', 'scale=-2:540,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', file]);
  return pathToFileURL(file).href;
}

// Encodes a sample at the chosen size in a few resolutions, scores each against the original, and keeps the best.
export async function outlook(r, { signal } = {}) {
  const { w, h } = R.canvas(r), full = Math.min(w, h), rate = R.rates(r).video, s = R.sample(r);
  if (R.tooSmall(r)) return { shortSide: full, look: 'impossible', minimumMB: R.minimumMB(r) };
  const cwd = tempFolder(), go = args => run('ffmpeg', ['-v', 'error', '-y', ...args], { signal, cwd });
  try {
    await go([...C.inputs(s.pieces, pathOf), '-filter_complex', C.graph(s, 1080, { withSound: false }), '-map', '[v]', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', 'original.mp4']);
    const scores = [];
    await Promise.all([...new Set([full, 720, 480].filter(x => x <= full))].map(async side => {
      const size = R.canvas(r, side);
      const x264 = ['-i', 'original.mp4', '-vf', `scale=${size.w}:${size.h}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'medium', '-b:v', String(Math.round(rate)), '-passlogfile', String(side)];
      await go([...x264, '-pass', '1', '-f', 'null', '-']);
      await go([...x264, '-pass', '2', `${side}.mp4`]);
      await go(['-i', `${side}.mp4`, '-i', 'original.mp4', '-filter_complex',
        `[0]scale=${w}:${h}:flags=bicubic[a];[a][1]libvmaf=n_threads=4:n_subsample=5:log_fmt=json:log_path=${side}.json`, '-f', 'null', '-']);
      scores.push({ side, score: JSON.parse(fs.readFileSync(path.join(cwd, `${side}.json`), 'utf8')).pooled_metrics.vmaf.mean });
    }));
    const best = scores.reduce((a, b) => b.score > a.score ? b : a);
    return { shortSide: best.side, look: best.score >= 80 ? 'same' : best.score >= 55 ? 'softer' : 'blurry', scores };
  } finally { remove(cwd); }
}

export async function save(r, known, { signal, onProgress }) {
  const cwd = tempFolder(), file = path.join(cwd, 'out.mp4'), length = R.length(r), first = r.pieces[0].info;
  const go = (args, from, to) => run('ffmpeg', ['-v', 'error', '-y', '-progress', 'pipe:1', '-nostats', ...args], { signal, cwd, onTime: t => onProgress(from + (to - from) * Math.min(1, t / length)) });
  try {
    if (R.canCopy(r)) await go(C.copy(first, first.path, file).slice(3), 0, 1);
    else if (r.limitMB == null) {
      await go([...C.inputs(r.pieces, pathOf), '-filter_complex', C.graph(r, 4320, {}), '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', ...C.aac(160e3), '-movflags', '+faststart', file], 0, 1);
    } else {
      const look = known?.shortSide ? known : await outlook(r, { signal });
      if (look.look === 'impossible') throw new Error(`That is too small for a video this long. Try ${look.minimumMB} MB or more.`);
      const rate = R.rates(r), withSound = rate.audio > 0, limit = r.limitMB * 1e6;
      for (let attempt = 0; ; attempt++) {
        const x264 = ['-c:v', 'libx264', '-preset', 'slow', '-b:v', String(Math.round(rate.video)), '-passlogfile', 'pass'];
        if (!attempt) await go([...C.inputs(r.pieces, pathOf), '-filter_complex', C.graph(r, look.shortSide, { withSound: false }), '-map', '[v]', ...x264, '-pass', '1', '-f', 'null', '-'], 0, 0.35);
        await go([...C.inputs(r.pieces, pathOf), '-filter_complex', C.graph(r, look.shortSide, { withSound }), '-map', '[v]',
          ...(withSound ? ['-map', '[a]', ...C.aac(rate.audio)] : []), ...x264, '-pass', '2', '-movflags', '+faststart', file], 0.35, 1);
        const size = fs.statSync(file).size;
        if (size <= limit) break;
        if (attempt === 2) throw new Error(`Could not get this video under ${r.limitMB} MB. Try a bigger size.`);
        rate.video *= limit * 0.94 / size;
      }
    }
    const made = await read(file);
    if (Math.abs(made.duration - length) > Math.max(1, length * 0.01)) throw new Error('The new video came out the wrong length, so it was not saved. Your original is unchanged.');
    const out = place(file, path.dirname(first.path), R.outputName(r));
    return { path: out, name: path.basename(out), bytes: made.bytes, length: made.duration };
  } finally { remove(cwd); }
}

// Next to the original, or in Downloads when that folder is read-only. Never over an existing file.
function place(file, folder, base) {
  for (const dir of [folder, downloads]) {
    for (let n = 1; ; n++) {
      const out = path.join(dir, `${base}${n > 1 ? ` ${n}` : ''}.mp4`);
      try { fs.copyFileSync(file, out, fs.constants.COPYFILE_EXCL); return out; } catch (e) {
        if (e.code === 'EEXIST') continue;
        if (dir === downloads || !['EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw e;
        break;
      }
    }
  }
}
