// Copies the shared screen into desktop/ui, and downloads the ffmpeg that goes inside the installer.
import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto';
import fs from 'node:fs'; import path from 'node:path';
const here = import.meta.dirname, web = path.join(here, '../web'), ui = path.join(here, 'ui');
fs.rmSync(ui, { recursive: true, force: true }); fs.mkdirSync(ui);
for (const f of ['index.html', 'style.css', 'app.js', 'recipe.js', 'commands.js', 'engine-desktop.js', 'icon.png']) fs.copyFileSync(path.join(web, f), path.join(ui, f));
fs.copyFileSync(path.join(here, '../assets/icon.png'), path.join(here, 'icon.png'));

const from = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/';
const builds = {
  win32: ['ffmpeg-n9.1-7-gb19b76de55-win64-gpl-shared-9.1.zip', '65b78c3dd8e2885e1ac98f8ff39ae04fde4d88e9373fe30f24b87a4644ff3df4'],
  linux: ['ffmpeg-n9.1-7-gb19b76de55-linux64-gpl-shared-9.1.tar.xz', '85073619134aceab23f39b27e60fc7fed27a59e15b40ad12555b172bf4b595a5'],
};
const build = builds[process.platform], to = path.join(here, 'ffmpeg');
if (build && !fs.existsSync(to)) {
  const [name, sha256] = build, file = path.join(here, name);
  const data = Buffer.from(await (await fetch(from + name)).arrayBuffer());
  if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${name} is not the file I expected`);
  fs.writeFileSync(file, data); fs.mkdirSync(to);
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32/tar.exe') : 'tar';
  execFileSync(tar, ['-xf', file, '-C', to, '--strip-components=1'], { stdio: 'inherit' });
  for (const extra of ['doc', 'include', 'man', 'presets', 'lib/pkgconfig']) fs.rmSync(path.join(to, extra), { recursive: true, force: true });
  if (process.platform === 'win32') fs.rmSync(path.join(to, 'lib'), { recursive: true, force: true });
  for (const f of ['ffplay', 'ffplay.exe']) fs.rmSync(path.join(to, 'bin', f), { force: true });
  fs.rmSync(file);
}
