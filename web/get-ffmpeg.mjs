// Copies the web build of ffmpeg from node_modules into web/vendor, where the page loads it from.
import fs from 'node:fs'; import path from 'node:path';
const here = import.meta.dirname, from = path.join(here, '../node_modules/@ffmpeg/core'), to = path.join(here, 'vendor');
fs.mkdirSync(to, { recursive: true });
for (const f of ['dist/umd/ffmpeg-core.js', 'dist/umd/ffmpeg-core.wasm', 'LICENSE']) fs.copyFileSync(path.join(from, f), path.join(to, path.basename(f)));
