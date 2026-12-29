// Does the work inside the page: ffmpeg runs in web workers, so nothing is uploaded.
// The video is encoded in parts of 250 frames, one worker each, because a single worker is slow.
import * as R from './recipe.js';
import * as C from './commands.js';

const sources = new Map();   // info.id -> { file, name }
const PART = 250;            // x264 starts a fresh frame this often anyway, so cutting here costs nothing
const phone = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
const memory = navigator.deviceMemory ?? 8;       // in GB. Each worker can use half of one.
const LANES = phone ? 2 : Math.max(2, Math.min(memory > 8 ? 8 : memory === 8 ? 5 : 3, (navigator.hardwareConcurrency || 4) - 1));
let nextId = 1, core;

export const supported = async () => typeof WebAssembly === 'object' && typeof Worker === 'function';
// Loads ffmpeg once and keeps it in memory, so starting a worker needs no connection.
export const warm = () => core ??= (async () => {
  try {
    const get = async file => { const a = await fetch(file); if (!a.ok) throw new Error(file); return a; };
    const [module, ...scripts] = await Promise.all([get('vendor/ffmpeg-core.wasm').then(a => WebAssembly.compileStreaming(a)),
      ...['vendor/ffmpeg-core.js', 'worker.js'].map(f => get(f).then(a => a.text()))]);
    return { module, script: URL.createObjectURL(new Blob([scripts.join('\n')], { type: 'text/javascript' })) };
  } catch (e) { core = null; console.error(e); throw new Error('Part of this page did not load. Check your connection and try again.'); }
})();

// MARK: Running ffmpeg

let busy = 0; const queue = [];
async function ffmpeg({ from = [], put = [], run, get = [], signal, onTime, onStep }) {
  const { module, script } = await warm();
  signal?.throwIfAborted();
  if (busy >= LANES) await new Promise(go => queue.push(go)); else busy++;
  let worker, stop;
  try {
    signal?.throwIfAborted();
    return await new Promise((done, fail) => {
      stop = () => fail(signal.reason); signal?.addEventListener('abort', stop);
      worker = new Worker(script);
      worker.onerror = e => fail(new Error(e.message || 'The page ran out of memory. Close other tabs, or use the app.'));
      worker.onmessage = ({ data }) => {
        if (data.error) fail(new Error(data.error)); else if (data.files) done(data.files);
        else if (data.finished) onStep?.(); else onTime?.(data.time);
      };
      worker.postMessage({ module, put, run, get, sources: [...new Set(from.map(i => i.id))].map(id => sources.get(id)) });
    });
  } finally {
    worker?.terminate(); signal?.removeEventListener('abort', stop);
    if (queue.length) queue.shift()(); else busy--;
  }
}
const pathOf = info => '/in/' + sources.get(info.id).name;
const text = bytes => new TextDecoder().decode(bytes);

export async function open(file) {
  const id = nextId++, name = `${id}.${(file.name.match(/\.(\w+)$/)?.[1] ?? 'mp4').toLowerCase()}`;
  sources.set(id, { file, name });
  let json;
  await warm();
  try { json = JSON.parse(text((await ffmpeg({ from: [{ id }], run: [['ffprobe', ...C.probe('/in/' + name), '-o', '/probe']], get: ['/probe'] }))[0])); } catch { throw C.cantOpen(file.name); }
  return { id, ...C.readProbe(json, file.name, file.size) };
}

export async function thumbs(info, count, done) {
  const each = 3, all = Array.from({ length: count }, (_, i) => i);
  await Promise.all(Array.from({ length: count / each }, async (_, k) => {
    const mine = all.slice(k * each, k * each + each);
    const files = await ffmpeg({ from: [info], get: mine.map(i => `/${i}.png`),
      run: mine.map(i => ['exec', ...C.thumb(info, pathOf(info), info.duration * (i + 0.5) / count, [`/${i}.png`])]) });
    files.forEach((f, n) => { const img = new Image(); img.alt = ''; img.draggable = false; img.src = URL.createObjectURL(new Blob([f], { type: 'image/png' })); done(mine[n], img); });
  }));
}

export const url = info => URL.createObjectURL(sources.get(info.id).file);

// Some browsers can't play MKV, so it gets an MP4 copy in memory to play.
export async function playable(info) {
  if (!info.fitsInMP4) throw new Error('no preview');
  return URL.createObjectURL(new Blob(await ffmpeg({ from: [info], run: [['exec', ...C.copy(info, pathOf(info), '/o.mp4')]], get: ['/o.mp4'] }), { type: 'video/mp4' }));
}

// MARK: Encoding in parts

function partsOf(r) {
  const fps = R.fps(r), parts = [];
  let before = 0, at = 0;
  for (const p of r.pieces) {
    const after = before + R.pieceLength(p) / r.speed, end = Math.max(at + 1, Math.round(after * fps));
    for (; at < end; at += Math.min(PART, end - at)) {
      parts.push({ p, frames: Math.min(PART, end - at), start: Math.max(0, p.start + (at / fps - before) * r.speed) });
    }
    before = after;
  }
  return parts;
}

const partInput = (r, part, side) => ['-v', 'error', '-y', '-ss', part.start.toFixed(4), '-t', (part.frames / R.fps(r) * r.speed + 0.3).toFixed(4),
  '-i', pathOf(part.p.info), '-map', `0:${part.p.info.videoStream}`, '-frames:v', String(part.frames),
  '-vf', `setpts=PTS/${r.speed},fps=fps=${R.fps(r)}:start_time=0,${C.picture(part.p, R.canvas(r, side))},tpad=stop_mode=clone:stop_duration=2`];
const X264 = ['-c:v', 'libx264', '-preset', 'medium'], PASS = ['/pass-0.log', '/pass-0.log.mbtree'];
const firstPass = (r, part, side, rate) => ['exec', ...partInput(r, part, side), ...X264, '-b:v', String(Math.round(rate)), '-pass', '1', '-passlogfile', '/pass', '-f', 'null', '-'];
const secondPass = (r, part, side, rate) => ['exec', ...partInput(r, part, side), ...X264, '-b:v', String(Math.round(rate)), '-pass', '2', '-passlogfile', '/pass', '/o.mp4'];

// The first pass writes down, for every frame, the quantizer it used and the bits that took. From that, x264's own
// formula predicts the bits at any other quantizer q. One q for the whole video gives hard parts a bigger share.
const framesIn = log => [...text(log).matchAll(/type:(\w).*? q:([\d.]+).*?tex:(\d+) mv:(\d+) misc:(\d+)/g)]
  .map(([, type, q, tex, mv, misc]) => ({ opening: type === 'I', q: 2 ** ((q - 12) / 6), tex: Number(tex), mv: Number(mv), misc: Number(misc) }));
const bitsAt = (frames, q, repeat = 1) => frames.reduce((n, f) => n + (f.opening ? 1 : repeat)
  * (f.tex * (f.q / q) ** 1.1 + f.mv * (Math.max(1, f.q) / Math.max(1, q)) ** 0.5 + f.misc), 0);
function quantizerFor(bits, bitsWith) {
  let low = -4, high = 12;
  for (let i = 0; i < 30; i++) { const mid = (low + high) / 2; if (bitsWith(2 ** mid) > bits) low = mid; else high = mid; }
  return 2 ** high;
}

// MARK: How will it look

// Encodes short samples in a few resolutions, scores each against the original, and keeps the best.
export async function outlook(r, signal) {
  const { w, h } = R.canvas(r), full = Math.min(w, h), rate = R.rates(r).video, s = R.sample(r, 2.5);
  if (R.tooSmall(r)) return { shortSide: full, look: 'impossible', minimumMB: R.minimumMB(r) };
  const parts = partsOf(s).slice(0, 6), rest = new AbortController(), scores = [];
  const any = signal ? AbortSignal.any([signal, rest.signal]) : rest.signal;
  const pick = 'select=not(mod(n\\,8)),setpts=N/TB', size = `scale=${w}:${h}:flags=bicubic,format=yuv420p`;
  const score = async side => {
    // A sample is shorter than a real part, so work out what the whole part would cost and give the sample its share.
    const first = await Promise.all(parts.map(async part => {
      const [log, tree] = await ffmpeg({ from: [part.p.info], signal: any, get: PASS, run: [firstPass(s, part, side, rate)] });
      return { frames: framesIn(log), repeat: PART / part.frames, put: [{ name: PASS[0], data: log }, { name: PASS[1], data: tree }] };
    }));
    const q = quantizerFor(rate * PART / R.fps(s) * parts.length, q => first.reduce((n, f) => n + bitsAt(f.frames, q, f.repeat), 0));
    const marks = await Promise.all(parts.map((part, i) => ffmpeg({ from: [part.p.info], signal: any, put: first[i].put, get: ['/ssim'], run: [
      secondPass(s, part, side, bitsAt(first[i].frames, q) / (part.frames / R.fps(s))),
      ['exec', '-v', 'error', '-i', '/o.mp4', ...partInput(s, part, side).slice(3, 9), '-filter_complex',
        `[0]${pick},${size}[a];[1:${part.p.info.videoStream}]fps=fps=${R.fps(s)}:start_time=0,${pick},${C.picture(part.p, { w, h })}[b];[a][b]ssim=stats_file=/ssim:shortest=1`, '-f', 'null', '-'],
    ] })));
    const all = marks.flatMap(m => [...text(m[0]).matchAll(/ Y:([\d.]+)/g)].map(x => Number(x[1])));
    scores.push({ side, score: all.reduce((a, b) => a + b, 0) / all.length });
    if (side === full && scores.at(-1).score >= 0.955) rest.abort();       // already good at full size, no need to try smaller ones
  };
  const smaller = [720, 480].filter(x => x < full), tryIt = side => score(side).catch(e => { if (!rest.signal.aborted) throw e; });
  await Promise.all([full, ...smaller.slice(0, 1)].map(tryIt));
  if (scores.length === 2 && smaller[1] && scores.find(s => s.side === smaller[0]).score > scores.find(s => s.side === full).score) await tryIt(smaller[1]);
  signal?.throwIfAborted();
  if (globalThis.SHRINK_LOG) console.log('scores', JSON.stringify(scores));
  const best = scores.reduce((a, b) => b.score > a.score ? b : a);
  return { shortSide: best.side, look: best.score >= 0.955 ? 'same' : best.score >= 0.91 ? 'softer' : 'blurry' };
}

// MARK: Saving

export async function save(r, known, onProgress, signal) {
  const length = R.length(r), infos = r.pieces.map(p => p.info);
  let data;
  if (R.canCopy(r)) {
    [data] = await ffmpeg({ from: infos, signal, run: [['exec', ...C.copy(infos[0], pathOf(infos[0]), '/o.mp4')]], get: ['/o.mp4'], onTime: t => onProgress(Math.min(1, t / length)) });
  } else {
    const shrink = r.limitMB != null, look = shrink ? known?.shortSide ? known : await outlook(r, signal) : { shortSide: 4320 };
    if (look.look === 'impossible') throw new Error(`That is too small for a video this long. Try ${look.minimumMB} MB or more.`);
    const side = look.shortSide, parts = partsOf(r), rate = shrink ? R.rates(r) : { audio: 160e3 }, limit = r.limitMB * 1e6;
    const work = parts.map(() => [0, 0]), frames = parts.reduce((n, p) => n + p.frames, 0), share = shrink ? 0.4 : 0;
    const report = () => onProgress(0.99 * work.reduce((n, w, i) => n + (w[0] * share + w[1] * (1 - share)) * parts[i].frames, 0) / frames);
    const during = (i, pass) => t => { work[i][pass] = Math.max(work[i][pass], Math.min(1, t * R.fps(r) / parts[i].frames)); report(); };
    const each = f => Promise.all(parts.map((part, i) => f(part, i)));

    const sound = rate.audio ? ffmpeg({ from: infos, signal, get: ['/a.m4a'], run: [['exec', '-v', 'error', '-y', ...C.inputs(r.pieces, pathOf),
      '-filter_complex', C.graph(r, side, { withPicture: false }), '-map', '[a]', ...C.aac(rate.audio), '/a.m4a']] }) : [];
    sound.catch?.(() => {});
    const join = async pictures => ffmpeg({ signal, get: ['/o.mp4'],
      put: [...pictures.map((data, i) => ({ name: `/${i}.mp4`, data })), { name: '/list', data: pictures.map((_, i) => `file '/${i}.mp4'\n`).join('') },
        ...(await sound).map(data => ({ name: '/a.m4a', data }))],
      run: [['exec', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', '/list', ...(rate.audio ? ['-i', '/a.m4a', '-map', '1:a'] : []), '-map', '0:v', '-c', 'copy', '-movflags', '+faststart', '/o.mp4']] });

    if (!shrink) {
      const pictures = await each(async (part, i) => (await ffmpeg({ from: [part.p.info], signal, onTime: during(i, 1), get: ['/o.mp4'],
        run: [['exec', ...partInput(r, part, side), ...X264, '-crf', '20', '/o.mp4']] }))[0]);
      [data] = await join(pictures);
    } else {
      const first = await each(async (part, i) => {
        const [log, tree] = await ffmpeg({ from: [part.p.info], signal, onTime: during(i, 0), get: PASS, run: [firstPass(r, part, side, rate.video)] });
        work[i][0] = 1; report();
        return { frames: framesIn(log), put: [{ name: PASS[0], data: new Blob([log]) }, { name: PASS[1], data: new Blob([tree]) }] };
      });
      for (let attempt = 0; ; attempt++) {
        const q = quantizerFor(rate.video * length, q => first.reduce((n, f) => n + bitsAt(f.frames, q), 0));
        const pictures = await each(async (part, i) => {
          const bitrate = Math.max(4e3, bitsAt(first[i].frames, q) / (part.frames / R.fps(r)));
          const [file] = await ffmpeg({ from: [part.p.info], signal, onTime: during(i, 1), put: first[i].put, get: ['/o.mp4'], run: [secondPass(r, part, side, bitrate)] });
          work[i][1] = 1; report();
          return file;
        });
        [data] = await join(pictures);
        if (globalThis.SHRINK_LOG) console.log('attempt', attempt, Math.round(rate.video), side, parts.length, 'parts', data.length);
        if (data.length <= limit) break;
        if (attempt === 2) throw new Error(`Could not get this video under ${r.limitMB} MB. Try a bigger size.`);
        rate.video *= limit * 0.94 / data.length;
        work.forEach(w => { w[1] = 0; });
      }
    }
  }
  const file = new File([data], R.outputName(r) + '.mp4', { type: 'video/mp4' });
  return { name: file.name, bytes: file.size, length, url: URL.createObjectURL(file) };
}
