/**
 * Generates the local sample assets used to verify source-switch convergence:
 *
 *   public/samples/stream-a/  — HLS, multi-bitrate ladder 1080p/720p/480p
 *   public/samples/stream-b/  — HLS, multi-bitrate ladder 720p/480p/360p (no 1080p)
 *   public/samples/movie.mp4  — progressive MP4 (no quality levels at all)
 *
 * Each source gets its own English / Russian WebVTT tracks so subtitle
 * reconciliation can be observed across switches.
 *
 * Run from the playground package:  node scripts/generate-samples.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const publicDir = resolve(here, '../public')
const samplesDir = resolve(publicDir, 'samples')

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg'

function run(args) {
  console.log('$ ffmpeg', args.join(' '))
  execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    stdio: 'inherit',
  })
}

// Synthetic 12s test source: moving test pattern + sine tone, no external input.
const TEST_SOURCE = [
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=1920x1080:rate=30:duration=12',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=440:duration=12',
]

function writeVtt(file, cues) {
  const body = cues.map(([start, end, text]) => `${start} --> ${end}\n${text}`).join('\n\n')
  writeFileSync(file, `WEBVTT\n\n${body}\n`)
}

function subtitleTracks(dir, label) {
  writeVtt(resolve(dir, 'en.vtt'), [
    ['00:00:00.500', '00:00:03.000', `${label} — English cue one`],
    ['00:00:03.500', '00:00:06.000', `${label} — English cue two`],
    ['00:00:08.000', '00:00:11.000', `${label} — English cue three`],
  ])
  writeVtt(resolve(dir, 'ru.vtt'), [
    ['00:00:00.500', '00:00:03.000', `${label} — русская реплика один`],
    ['00:00:03.500', '00:00:06.000', `${label} — русская реплика два`],
    ['00:00:08.000', '00:00:11.000', `${label} — русская реплика три`],
  ])
}

function normalizePlaylistPaths(dir) {
  // ffmpeg on Windows writes backslash segment/playlist URIs; HLS requires
  // forward-slash relative URIs (RFC 8216), so rewrite every generated playlist.
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      normalizePlaylistPaths(full)
    } else if (entry.name.endsWith('.m3u8')) {
      const text = readFileSync(full, 'utf8').replaceAll('\\', '/')
      writeFileSync(full, text)
    }
  }
}

function buildHls({ name, label, sizes, bitrates }) {
  const dir = resolve(samplesDir, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const args = [...TEST_SOURCE]
  sizes.forEach((size, index) => {
    args.push(
      '-map',
      '0:v',
      '-map',
      '1:a',
      `-s:v:${index}`,
      size,
      `-c:v:${index}`,
      'libx264',
      `-b:v:${index}`,
      bitrates[index],
      `-maxrate:v:${index}`,
      bitrates[index],
      `-bufsize:v:${index}`,
      `${Number.parseInt(bitrates[index], 10) * 2}k`,
      `-g:v:${index}`,
      '60',
      `-keyint_min:v:${index}`,
      '60',
      `-sc_threshold:v:${index}`,
      '0',
    )
  })
  args.push(
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_playlist_type',
    'vod',
    '-hls_flags',
    'independent_segments',
    '-master_pl_name',
    'index.m3u8',
    '-var_stream_map',
    sizes.map((_, i) => `v:${i},a:${i}`).join(' '),
    resolve(dir, 'level-%v/index.m3u8'),
  )
  run(args)
  normalizePlaylistPaths(dir)
  subtitleTracks(dir, label)
  console.log(`✓ HLS ${name}`)
}

function buildMp4() {
  const dir = resolve(samplesDir)
  mkdirSync(dir, { recursive: true })
  run([
    ...TEST_SOURCE,
    '-s:v',
    '1280x720',
    '-c:v',
    'libx264',
    '-b:v',
    '2500k',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    resolve(dir, 'movie.mp4'),
  ])
  const subDir = resolve(dir, 'movie')
  rmSync(subDir, { recursive: true, force: true })
  mkdirSync(subDir, { recursive: true })
  // MP4 deliberately ships English only, so switching to it while Russian is
  // selected exercises the fallback-to-default track path.
  writeVtt(resolve(subDir, 'en.vtt'), [
    ['00:00:00.500', '00:00:03.000', 'MP4 — English cue one'],
    ['00:00:03.500', '00:00:06.000', 'MP4 — English cue two'],
    ['00:00:08.000', '00:00:11.000', 'MP4 — English cue three'],
  ])
  console.log('✓ MP4 movie.mp4')
}

buildHls({
  name: 'stream-a',
  label: 'Stream A',
  sizes: ['1920x1080', '1280x720', '854x480'],
  bitrates: ['5000k', '2500k', '1200k'],
})

buildHls({
  name: 'stream-b',
  label: 'Stream B',
  sizes: ['1280x720', '854x480', '640x360'],
  bitrates: ['2500k', '1100k', '800k'],
})

buildMp4()

console.log('\nAll samples generated under', samplesDir)
