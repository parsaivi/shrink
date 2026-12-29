// ffmpeg commands shared by the web page and the Windows and Ubuntu apps.
import * as R from './recipe.js';

export const probe = path => ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', path];

export function readProbe(json, name, bytes) {
  const { streams = [], format = {} } = json;
  const v = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic), a = streams.find(s => s.codec_type === 'audio');
  if (!v?.width) throw new Error(`“${name}” has no video in it.`);
  const duration = Number(format.duration ?? v.duration);
  if (!(duration > 0.1)) throw new Error(`“${name}” has no length. If it is still recording, stop the recording first.`);
  const turned = Math.abs(v.side_data_list?.find(d => 'rotation' in d)?.rotation ?? 0) % 180 === 90;
  const [n, d] = (v.avg_frame_rate ?? '30/1').split('/').map(Number), audioCodec = a?.codec_name ?? null;
  return {
    name, bytes, duration, videoCodec: v.codec_name, audioCodec, videoStream: v.index,
    width: turned ? v.height : v.width, height: turned ? v.width : v.height, fps: n > 0 && d > 0 ? n / d : 30,
    isHDR: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer),
    fitsInMP4: ['h264', 'hevc'].includes(v.codec_name) && [null, 'aac', 'mp3', 'ac3', 'eac3', 'alac'].includes(audioCodec),
  };
}
export const cantOpen = name => new Error(`“${name}” can’t be opened. It may be damaged, or still recording.`);

export const copy = (info, from, to) => ['-v', 'error', '-y', '-i', from, '-map', `0:${info.videoStream}`, '-map', '0:a?', '-c', 'copy',
  ...(info.videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : []), '-movflags', '+faststart', to];

export const thumb = (info, from, time, to) => ['-v', 'error', '-y', '-ss', time.toFixed(3), '-i', from, '-map', `0:${info.videoStream}`,
  '-frames:v', '1', '-vf', 'scale=-2:112', ...to];

export const inputs = (pieces, pathOf) => pieces.flatMap(p => ['-ss', p.start.toFixed(3), '-t', R.pieceLength(p).toFixed(3), '-i', pathOf(p.info)]);

export function picture(p, { w, h }) {
  const hdr = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,';
  return `${p.info.isHDR ? hdr : ''}scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;
}

const sound = (p, i) => (p.info.audioCodec ? `[${i}:a:0]aresample=48000:async=1:first_pts=0,apad` : 'anullsrc=r=48000:cl=stereo')
  + `,atrim=duration=${R.pieceLength(p).toFixed(3)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`;

export function graph(r, side, { withPicture = true, withSound = true }) {
  const size = R.canvas(r, side), fps = R.fps(r), n = r.pieces.length, parts = [];
  const all = letter => r.pieces.map((_, i) => `[${letter}${i}]`).join('');
  if (withPicture) {
    r.pieces.forEach((p, i) => parts.push(`[${i}:${p.info.videoStream}]${picture(p, size)},fps=${fps}[v${i}]`));
    parts.push(`${all('v')}concat=n=${n}:v=1:a=0,setpts=PTS/${r.speed},fps=${fps}[v]`);
  }
  if (withSound) {
    r.pieces.forEach((p, i) => parts.push(sound(p, i)));
    parts.push(`${all('a')}concat=n=${n}:v=0:a=1,atempo=${r.speed}[a]`);
  }
  return parts.join(';');
}

export const aac = rate => ['-c:a', 'aac', '-b:a', String(Math.round(rate)), '-ac', rate < 90e3 ? '1' : '2'];
