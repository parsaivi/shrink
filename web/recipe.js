// The rules every version of Shrink follows. A recipe is { pieces: [{ info, start, end }], limitMB, speed }.
// limitMB is null when the video is only cut or joined.

export const pieceLength = p => Math.max(0, p.end - p.start);
const isWhole = p => p.start < 0.05 && p.end > p.info.duration - 0.05;
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);

export const uncutLength = r => sum(r.pieces, pieceLength);
export const length = r => uncutLength(r) / r.speed;
export const currentBytes = r => sum(r.pieces, p => p.info.bytes * pieceLength(p) / p.info.duration);
export const fps = r => Math.min(30, Math.max(...r.pieces.map(p => p.info.fps)) || 30);

// Nothing to encode: the video only needs an MP4 wrapper.
export function canCopy(r) {
  const p = r.pieces[0];
  if (r.pieces.length !== 1 || !isWhole(p) || r.speed !== 1 || !p.info.fitsInMP4) return false;
  return r.limitMB == null || p.info.bytes < r.limitMB * 1e6 * 0.985;
}

export function canvas(r, shortSide = 1080) {
  const f = r.pieces[0].info, k = Math.min(1, shortSide / Math.min(f.width, f.height));
  const even = x => Math.max(2, Math.round(x * k / 2) * 2);
  return { w: even(f.width), h: even(f.height) };
}

// Bits per second for picture and sound that land just under the limit.
export function rates(r) {
  const total = r.limitMB * 8e6 * 0.955 / length(r);
  const audio = r.pieces.every(p => !p.info.audioCodec) ? 0
    : total < 350e3 ? Math.min(56e3, total * 0.3) : total < 900e3 ? 96e3 : 128e3;
  return { video: Math.min(total - audio, Math.max(60e3, currentBytes(r) * 8 / length(r))), audio };  // never bigger than it is now
}
export const tooSmall = r => rates(r).video < 28e3;
export const minimumMB = r => Math.max(1, Math.ceil(60e3 * length(r) / 8e6));

// Short parts from the start, middle and end, or all of it when it is short.
export function sample(r, seconds = 8) {
  const total = uncutLength(r);
  if (total <= seconds * 3 + 2) return { ...r, speed: 1 };
  const pieces = [];
  for (const spot of [0.1, 0.5, 0.85]) {
    let t = spot * (total - seconds);
    for (const p of r.pieces) {
      if (t < pieceLength(p)) {
        pieces.push({ info: p.info, start: p.start + t, end: Math.min(p.end, p.start + t + seconds) });
        break;
      }
      t -= pieceLength(p);
    }
  }
  return { ...r, speed: 1, pieces: pieces.filter(p => pieceLength(p) > 0.5) };
}

// 10:31 with a 10 minute limit gives 1.055, which ends at 9:58.
export function speedFor(seconds, minutes) {
  const limit = minutes * 60;
  return limit >= 1 && seconds > limit ? seconds / (limit - Math.min(2, limit * 0.01)) : 1;
}

export function outputName(r) {
  const p = r.pieces[0], mb = r.limitMB;
  const note = mb != null ? `under ${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`
    : r.pieces.length > 1 ? 'joined' : r.speed > 1 ? 'faster' : isWhole(p) ? '' : 'cut';
  return p.info.name.replace(/\.[^.]+$/, '') + (note && ` (${note})`);
}

export const words = s => s < 60 ? `${Math.max(1, Math.floor(s / 5) * 5)} seconds`
  : Math.round(s / 60) === 1 ? 'a minute' : `${Math.round(s / 60)} minutes`;

export function clock(s) {
  const t = Math.round(s), h = Math.floor(t / 3600), two = n => String(n).padStart(2, '0');
  return h ? `${h}:${two(Math.floor(t % 3600 / 60))}:${two(t % 60)}` : `${Math.floor(t / 60)}:${two(t % 60)}`;
}

// "7:37", "1:02:10", "457" and "7:37.5" all work.
export function seconds(text) {
  const parts = text.trim().split(':').map(x => x.trim() === '' ? NaN : Number(x));
  return parts.length > 3 || parts.some(Number.isNaN) ? null : parts.reduce((n, x) => n * 60 + x, 0);
}

export const size = b => b < 9.95e6 ? `${(b / 1e6).toFixed(1)} MB` : b < 1e9 ? `${Math.round(b / 1e6)} MB` : `${(b / 1e9).toFixed(1)} GB`;
