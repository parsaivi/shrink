// Runs a few ffmpeg commands on their own thread, then stops. One worker per job keeps memory in check.
importScripts('vendor/ffmpeg-core.js');
onmessage = async ({ data: { module, sources, put, run, get } }) => {
  const log = [];
  try {
    const core = await createFFmpegCore({
      mainScriptUrlOrBlob: `${location.href}#${btoa(JSON.stringify({ wasmURL: 'vendor/ffmpeg-core.wasm', workerURL: '' }))}`,
      instantiateWasm: (imports, ready) => { WebAssembly.instantiate(module, imports).then(i => ready(i, module)); return {}; },
    });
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
