import * as R from './recipe.js';
const engine = await import(window.desktop ? './engine-desktop.js' : './engine-web.js');

const $ = id => document.getElementById(id);
const video = $('video');
document.body.dataset.kind = window.desktop ? 'desktop' : 'web';
$('web-only').hidden = !!window.desktop;

let clips = [];        // { info, start, end, url, el }
let selected = null, playhead = 0, playing = false, screen = 'empty';
let look = null, checking = null, saving = null, result = null;

const stored = (key, fallback) => { try { return Number(localStorage.getItem(key) ?? fallback); } catch { return fallback; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
let limitMB = stored('limitMB', 20);      // 0 means don't shrink
let customMB = stored('customMB', 100), other = limitMB > 0 && ![10, 20, 50].includes(limitMB);
let minutes = stored('minutes', 10), speedUp = false;

function recipe() {
  const pieces = clips.map(({ info, start, end }) => ({ info, start, end }));
  const r = { pieces, limitMB: limitMB || null, speed: 1 };
  if (speedUp) r.speed = R.speedFor(R.uncutLength(r), minutes);
  return r;
}

function show(name) {
  screen = name; document.body.dataset.screen = name;
  $('empty').hidden = name !== 'empty'; $('editor').hidden = name === 'empty';
  for (const id of ['edit', 'saving', 'done']) $(id).hidden = id !== name;
}
function problem(e) { $('problem-text').textContent = e.message; if (!$('problem').open) $('problem').showModal(); }

// MARK: Opening

async function open(files) {
  if (!files.length || screen === 'saving') return;
  $('opening').textContent = 'Opening…';
  for (const file of files) {
    try {
      const info = await engine.open(file);
      addClip({ info, start: 0, end: info.duration, url: engine.url(info) });
    } catch (e) { problem(e); }
  }
  $('opening').textContent = '';
  if (clips.length) { show('edit'); check(); }
}

function addClip(clip) {
  const el = clip.el = $('clip').content.firstElementChild.cloneNode(true), $$ = s => el.querySelector(s);
  const { info } = clip, track = $$('.track');
  $$('.title span').textContent = info.name;
  $$('.remove').onclick = () => remove(clip);
  const timeAt = e => { const b = track.getBoundingClientRect(); return (e.clientX - b.left) / b.width * info.duration; };
  const drag = (target, move) => target.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault(); e.stopPropagation(); target.focus?.({ focusVisible: false }); target.setPointerCapture(e.pointerId);
    const off = target === track ? 0 : timeAt(e) - (target.classList.contains('left') ? clip.start : clip.end);
    const go = e => move(timeAt(e) - off);
    if (target === track) go(e);
    target.onpointermove = go;
    target.onpointerup = target.onpointercancel = () => { target.onpointermove = null; };
  });
  drag(track, t => { select(clip); pause(); seek(Math.min(Math.max(clip.start, t), clip.end)); });
  for (const side of ['start', 'end']) {
    const grip = $$(side === 'start' ? '.left' : '.right'), field = $$('input.' + side);
    drag(grip, t => cut(clip, side, t));
    grip.onkeydown = e => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (step) { e.preventDefault(); cut(clip, side, clip[side] + step * (e.shiftKey ? 10 : 1)); }
    };
    field.onfocus = () => field.select();
    field.onkeydown = e => { if (e.key === 'Enter') field.blur(); };
    field.onblur = () => {
      const t = R.seconds(field.value);
      if (t != null && R.clock(t) !== R.clock(clip[side])) cut(clip, side, t);
      field.value = R.clock(clip[side]);
    };
  }
  const film = $$('.film'), count = 12;
  for (let i = 0; i < count; i++) film.append(document.createElement('span'));
  engine.thumbs(info, count, (i, image) => { if (image) film.children[i].replaceWith(image); }).catch(() => {});
  clips.push(clip); $('clips').append(el);
  if (!selected) select(clip); else draw();
}

function remove(clip) {
  clip.el.remove(); clips = clips.filter(c => c !== clip);
  if (!clips.length) return reset();
  if (selected === clip) { selected = null; select(clips[0]); }
  check();
}
function reset() {
  checking?.abort(); pause(); video.removeAttribute('src'); video.load();
  clips.forEach(c => c.el.remove()); clips = []; selected = null; look = null; speedUp = false; show('empty');
}

// MARK: Playing and cutting

function select(clip) {
  if (selected === clip) return;
  pause(); selected = clip; playhead = clip.start;
  video.src = clip.url; seek(playhead); draw();
}
video.onerror = async () => {
  const clip = selected;
  if (!clip || clip.copied || !video.getAttribute('src')) return;
  clip.copied = true;
  try { clip.url = await engine.playable(clip.info); } catch { return; }
  if (selected === clip) { video.src = clip.url; seek(playhead); }
};
function seek(t) { playhead = t; video.currentTime = t; draw(); }
function pause() { video.pause(); playing = false; document.body.classList.remove('playing'); $('play').setAttribute('aria-label', 'Play'); }
function togglePlay() {
  if (!selected) return;
  if (playing) return pause();
  if (playhead < selected.start || playhead >= selected.end - 0.1) seek(selected.start);
  playing = true; document.body.classList.add('playing'); $('play').setAttribute('aria-label', 'Pause');
  video.play().catch(pause);
  const tick = () => {
    if (!playing) return;
    playhead = video.currentTime;
    if (playhead >= selected.end || video.ended) pause();
    draw(); requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function cut(clip, side, t) {
  select(clip); pause();
  if (side === 'start') clip.start = Math.min(Math.max(0, t), clip.end - 0.5);
  else clip.end = Math.max(Math.min(clip.info.duration, t), clip.start + 0.5);
  seek(clip[side]); check();
}

// MARK: How it will look

let wait;
function check() {
  checking?.abort(); clearTimeout(wait); look = null; draw();
  const r = recipe();
  if (!clips.length || r.limitMB == null || R.canCopy(r)) return;
  const job = checking = new AbortController();
  wait = setTimeout(async () => {
    try {
      const found = await engine.outlook(r, job.signal);
      if (!job.signal.aborted) { look = found; draw(); }
    } catch (e) { if (!job.signal.aborted) { look = { look: 'unknown' }; draw(); console.error(e); } }
  }, 400);
}

function message(r) {
  if (R.canCopy(r)) return [r.limitMB == null ? 'Saves an MP4 copy that opens anywhere.' : 'Already small enough. Saves an MP4 copy.'];
  if (r.limitMB == null) return ['Keeps the quality.'];
  if (R.tooSmall(r)) return [`Too small for a video this long. Try ${R.minimumMB(r)} MB or more.`, 'warn', 'stop'];
  return {
    same: ['Will look about the same.'], softer: ['Will look a little softer.'],
    blurry: ['Will look blurry. A bigger size will look better.', 'warn'], unknown: [''],
  }[look?.look] ?? ['Checking how it will look…'];
}

// MARK: Drawing

function draw() {
  if (!clips.length) return;
  for (const c of clips) {
    const $$ = s => c.el.querySelector(s), at = t => `${Math.min(Math.max(t / c.info.duration, 0), 1) * 100}%`;
    c.el.classList.toggle('selected', c === selected);
    $$('.before').style.width = at(c.start); $$('.after').style.width = at(c.info.duration - c.end);
    $$('.frame').style.left = at(c.start); $$('.frame').style.right = at(c.info.duration - c.end);
    $$('.grip.left').style.left = at(c.start); $$('.grip.right').style.left = at(c.end);
    if (c === selected) $$('.playhead').style.left = at(playhead);
    for (const side of ['start', 'end']) {
      const field = $$('input.' + side), grip = $$(side === 'start' ? '.left' : '.right');
      if (document.activeElement !== field) field.value = R.clock(c[side]);
      grip.setAttribute('aria-valuenow', Math.round(c[side])); grip.setAttribute('aria-valuemax', Math.round(c.info.duration));
      grip.setAttribute('aria-valuetext', R.clock(c[side]));
    }
  }
  for (const b of $('sizes').children) {
    const on = b.dataset.mb === 'other' ? other : !other && Number(b.dataset.mb) === limitMB;
    b.classList.toggle('on', on); if (b.role === 'radio') b.setAttribute('aria-checked', on);
  }
  if (document.activeElement !== $('custom')) $('custom').value = customMB;
  if (document.activeElement !== $('minutes')) $('minutes').value = minutes;
  $('speedup').checked = speedUp;
  const r = recipe(), s = r.speed, [text, tone, stop] = message(r);
  $('faster').textContent = !speedUp ? '' : s === 1 ? 'Already short enough' : `Plays ${s.toFixed(s < 1.1 ? 2 : 1)}× faster${s > 1.5 ? ', hard to follow' : ''}`;
  $('faster').classList.toggle('warn', s > 1.5);
  $('now').textContent = `${R.clock(R.length(r))} long, ${R.size(R.currentBytes(r))} now`;
  $('message').textContent = text; $('message').classList.toggle('warn', !!tone);
  $('save').disabled = !!stop;
}

// MARK: Saving

async function save() {
  if (screen !== 'edit') return;
  pause(); checking?.abort(); clearTimeout(wait);
  const r = recipe(), job = saving = new AbortController();
  let began = Date.now(), last = 0;
  const progress = p => {
    if (job.signal.aborted) return;
    if (p < last - 0.5) began = Date.now();        // a second try started
    last = p; $('progress').value = p; $('percent').textContent = `Saving, ${Math.floor(p * 100)}%`;
    $('left').textContent = p > 0.06 ? `About ${R.words((Date.now() - began) / 1000 / p * (1 - p))} left` : '';
  };
  $('progress').value = 0; $('percent').textContent = 'Getting ready…'; $('left').textContent = ''; show('saving');
  try {
    result = await engine.save(r, look, progress, job.signal);
    if (job.signal.aborted) return;
    $('saved').textContent = `Saved: ${R.size(result.bytes)}, ${R.clock(result.length)} long`;
    $('where').textContent = `${result.name}, was ${R.size(R.currentBytes(r))}`;
    $('reveal').hidden = !result.path; $('download').hidden = !result.url;
    if (result.url) { $('download').href = result.url; $('download').download = result.name; $('download').click(); }
    show('done');
  } catch (e) {
    if (job.signal.aborted) return;
    show('edit'); check(); problem(e);
  }
}

// MARK: Buttons

$('choose').onclick = $('add').onclick = () => { engine.warm?.().catch(() => {}); $('picker').click(); };
$('picker').onchange = async () => { const files = [...$('picker').files]; $('picker').value = ''; await open(files); };
$('play').onclick = togglePlay;
$('save').onclick = save;
$('cancel').onclick = () => { saving?.abort(); show('edit'); check(); };
$('back').onclick = () => { show('edit'); check(); };
$('new').onclick = reset;
$('reveal').onclick = () => engine.reveal(result.path);
$('sizes').onclick = e => {
  const b = e.target.closest('[data-mb]'); if (!b || b.dataset.mb === 'other' && other) return;
  other = b.dataset.mb === 'other'; limitMB = other ? customMB : Number(b.dataset.mb); store('limitMB', limitMB); check();
  if (other) { $('custom').focus(); $('custom').select(); }
};
$('custom').oninput = () => {
  const n = parseFloat($('custom').value.replace(',', '.'));
  if (n > 0) { customMB = limitMB = n; store('customMB', n); store('limitMB', n); check(); }
};
$('custom').onblur = draw;
$('speedup').onchange = () => { speedUp = $('speedup').checked; check(); };
$('minutes').oninput = () => {
  const n = parseFloat($('minutes').value);
  if (n > 0) { minutes = n; store('minutes', n); speedUp = true; check(); }
};
$('minutes').onblur = draw;
addEventListener('keydown', e => {
  if (e.key === ' ' && screen !== 'empty' && !e.target.closest('input,button,a,dialog')) { e.preventDefault(); togglePlay(); }
  if (e.key === 'Escape' && screen === 'saving') $('cancel').click();
});
addEventListener('dragenter', () => engine.warm?.().catch(() => {}));
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('dragging'); open([...e.dataTransfer.files]); });
addEventListener('beforeunload', e => { if (screen === 'saving' && !window.desktop) e.preventDefault(); });

if (!await engine.supported()) {
  $('choose').disabled = true;
  $('opening').textContent = 'This browser is too old for this page. Update it, or get the app below.';
}
document.body.dataset.ready = 'yes';
