// Runs a few ffmpeg commands on their own thread, then stops. One worker per job keeps memory in check.
// The page puts this file after vendor/ffmpeg-core.js and starts workers from the two together.
onmessage = async ({ data: { module, sources, put, run, get } }) => {
  const log = [];
  try {
    // Left alone, this build of ffmpeg downloads all 35 MB again for every worker. Hand it the copy the page already has.
    self.fetch = async () => null;
    WebAssembly.instantiateStreaming = async (_, imports) => ({ module, instance: await WebAssembly.instantiate(module, imports) });
    const core = await createFFmpegCore({ mainScriptUrlOrBlob: `${location.href}#${btoa(JSON.stringify({ wasmURL: '', workerURL: '' }))}` });
    core.setLogger(m => log.push(m.message));
    core.setProgress(p => postMessage({ time: p.time / 1e6 }));
    core.FS.mkdir('/in');
    if (sources.length) core.FS.mount(core.FS.filesystems.WORKERFS, { blobs: sources.map(s => ({ name: s.name, data: s.file })) }, '/in');
    for (const f of put) core.FS.writeFile(f.name, f.data instanceof Blob ? new Uint8Array(await f.data.arrayBuffer()) : f.data);
    for (const [program, ...args] of run) {
      log.length = 0;
      core.reset();
      const code = core[program](...args);
      if (code) throw new Error(log.slice(-3).join('\n') || `${program} stopped with ${code}`);
      postMessage({ finished: true });
    }
    const files = get.map(name => core.FS.readFile(name));
    postMessage({ files }, files.map(f => f.buffer));
  } catch (e) { postMessage({ error: String(e?.message ?? e) }); }
};
