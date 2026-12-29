// The Windows and Ubuntu apps: this side only passes requests on to desktop/engine.js, which runs ffmpeg.
const { call, cancel, onProgress, pathOf } = window.desktop;
let nextId = 1; const listeners = new Map();
onProgress((id, p) => listeners.get(id)?.(p));

async function ask(method, args, { signal, progress } = {}) {
  const id = nextId++, stop = () => cancel(id);
  signal?.throwIfAborted(); signal?.addEventListener('abort', stop);
  if (progress) listeners.set(id, progress);
  try {
    const { value, error } = await call(id, method, args);
    signal?.throwIfAborted();
    if (error) throw new Error(error);
    return value;
  } finally { signal?.removeEventListener('abort', stop); listeners.delete(id); }
}

export const supported = async () => true;
export const open = file => ask('open', [pathOf(file)]);
export const url = info => info.url;
export const playable = info => ask('playable', [info]);
export const outlook = (r, signal) => ask('outlook', [r], { signal });
export const save = (r, look, progress, signal) => ask('save', [r, look], { signal, progress });
export const reveal = path => ask('reveal', [path]);
export const thumbs = (info, count, done) => Promise.all(Array.from({ length: count }, async (_, i) => {
  const img = new Image(); img.alt = ''; img.draggable = false;
  img.src = await ask('thumb', [info, info.duration * (i + 0.5) / count]); done(i, img);
}));
