// ffmpeg stream-copies WebCodecs outputs (join parallel segments, add audio, wrap raw bitstreams) and encodes raw RGBA
// frames to ProRes 4444 (.mov) when --codec prores4444 is requested for alpha output.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const aborted = signal => signal?.reason ?? new DOMException('This operation was aborted', 'AbortError');

// A killed process reports 'error' before it is gone. Both run() and spawnProres() settle on 'close' instead when the
// signal aborted, so the caller only cleans up temp files and .part after the process has really exited and let go of them.
export function run(cmd, args, signal) {   // signal: an AbortSignal that kills the process
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let out = '', err = '', settled = false;
    const settle = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', e => {
      if (e.name === 'AbortError') return;   // reported below, once the process has closed
      settle(no, new Error(`${cmd} could not start: ${e.message}`));
    });
    p.on('close', code => code === 0 && !signal?.aborted ? settle(ok, out)   // a clean exit stays clean, even if a cancel raced it
      : signal?.aborted ? settle(no, aborted(signal)) : settle(no, new Error(`${cmd} exited with ${code}: ${err.trim().split('\n').slice(-6).join('\n')}`)));
  });
}

// Spawn ffmpeg reading straight RGBA frames from stdin and writing a ProRes 4444 .mov with 16-bit alpha.
export function spawnProres({ width, height, fps, out, signal }) {
  const args = [
    '-y', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-f', 'mov', out,
  ];
  const p = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'], signal });
  let err = '', reason;
  p.stderr.on('data', d => err += d);
  p.stdin.on('error', () => {});   // handled by close/exit below
  const done = new Promise((ok, no) => {
    p.on('error', e => {
      if (e.name !== 'AbortError') no(new Error(`ffmpeg could not start: ${e.message}`));
      else reason ??= signal?.reason;   // reported on close, once ffmpeg has exited
    });
    p.on('close', code => {
      const why = reason ?? (signal?.aborted ? aborted(signal) : null);
      if (why) no(why); else if (code === 0) ok(); else no(new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').slice(-6).join('\n')}`));
    });
  });
  return {
    stdin: p.stdin,
    path: out,
    finish: () => { if (!p.stdin.writableEnded) p.stdin.end(); return done; },
    // Stops ffmpeg and reports it as aborted, but only if it has not already finished: a clean exit stays clean, so a
    // cancel that raced the last frame still fails the render rather than passing a kill off as success.
    abort: () => {
      if (p.exitCode === null && p.signalCode === null) { reason ??= aborted(signal); try { p.kill(); } catch {} }
      return done.catch(() => {});
    },
  };
}

// BT.709 with the range the encoder used (limited when Chrome drew on a GPU, full when it drew in software), written
// into the bitstream itself (VUI) so the tag survives any later remux.
const vui = full => `colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=${full ? 1 : 0}`;

// inputs: MP4/MOV segments (one or more) or one raw Annex B file. Output: fast-start MP4 (AAC) or ProRes 4444 MOV (PCM).
export async function finalize({ inputs, raw, codec, fps, audio, out, duration, tmp, signal, fullRange = false }) {
  const prores = codec === 'prores4444';
  const args = ['-y', '-loglevel', 'error'];
  if (raw) args.push('-f', codec === 'hevc' ? 'hevc' : 'h264', '-framerate', String(fps), '-i', inputs[0]);
  else if (inputs.length === 1) args.push('-i', inputs[0]);
  else {
    const list = join(tmp, 'concat.txt');
    writeFileSync(list, inputs.map(p => `file '${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`).join('\n') + '\n');
    args.push('-f', 'concat', '-safe', '0', '-i', list);
  }
  if (audio) args.push('-i', audio, '-map', '0:v:0', '-map', '1:a:0', ...(prores ? ['-c:a', 'pcm_s16le', '-ar', '48000'] : ['-c:a', 'aac', '-b:a', '320k']), '-t', duration.toFixed(6));
  else args.push('-map', '0:v:0');
  if (prores) {
    args.push('-c:v', 'copy', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
      '-movflags', '+faststart', '-f', 'mov', out);
  } else {
    args.push('-c:v', 'copy', '-bsf:v', `${codec === 'hevc' ? 'hevc' : 'h264'}_metadata=${vui(fullRange)}`,
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', fullRange ? 'pc' : 'tv',
      ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []), '-movflags', '+faststart', '-f', 'mp4', out);
  }
  await run('ffmpeg', args, signal);
}

export async function probeVideo(file) {
  const out = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries',
    'stream=codec_name,profile,width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries,r_frame_rate,avg_frame_rate,nb_frames,nb_read_packets,duration:format=duration,size',
    '-of', 'json', file]);
  const j = JSON.parse(out), s = j.streams[0];
  return { ...s, frames: Number(s.nb_read_packets), duration: Number(s.duration), formatDuration: Number(j.format.duration), size: Number(j.format.size) };
}
