import { app, BrowserWindow, ipcMain, shell, Menu } from 'electron';
import fs from 'node:fs'; import path from 'node:path';
import * as engine from './engine.js';

const here = import.meta.dirname, packed = path.join(process.resourcesPath, 'ffmpeg'), local = path.join(here, 'ffmpeg');
const jobs = new Map(), methods = { open: engine.open, thumb: engine.thumb, playable: engine.playable, outlook: engine.outlook, save: engine.save, reveal: async file => shell.showItemInFolder(file) };
const thumbs = { busy: 0, queue: [] };

ipcMain.handle('call', async (e, id, method, args) => {
  const job = new AbortController(); jobs.set(id, job);
  const few = method === 'thumb';                 // four pictures at a time
  if (few) { if (thumbs.busy >= 4) await new Promise(go => thumbs.queue.push(go)); else thumbs.busy++; }
  try {
    const options = { signal: job.signal, onProgress: p => { if (!e.sender.isDestroyed()) e.sender.send('progress', id, p); } };
    return { value: await methods[method](...args, ...(method === 'outlook' || method === 'save' ? [options] : [])) };
  } catch (err) { return { error: err.message }; } finally {
    jobs.delete(id);
    if (few) { if (thumbs.queue.length) thumbs.queue.shift()(); else thumbs.busy--; }
  }
});
ipcMain.on('cancel', (_, id) => jobs.get(id)?.abort());

app.whenReady().then(() => {
  engine.setup({ toolFolder: process.env.SHRINK_FFMPEG ?? [packed, local].find(d => fs.existsSync(d)) ?? '', downloads: app.getPath('downloads') });
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 820, height: 760, minWidth: 640, minHeight: 640, title: 'Shrink', icon: path.join(here, 'icon.png'),
    webPreferences: { preload: path.join(here, 'preload.cjs') },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(here, 'ui/index.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', engine.quit);
