// Small skill scripts on made-up input: synth_sfx.py writes its sounds, contact_sheet.py lays stills out in time order,
// split.py cuts a picture into layers that stack back into it, and palette.py finds a picture's colours and measures
// how much of an asset is off the kit's palette. Needs Python with numpy, scipy and Pillow, and ffmpeg.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const scripts = fileURLToPath(new URL('../skills/motlab/scripts/', import.meta.url));
const assetScripts = fileURLToPath(new URL('../skills/motlab-assets/scripts/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'motlab-scripts-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const py = (args, opts = {}) => {
  const r = spawnSync(python, args, { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, ...opts });
  assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  return r.stdout;
};
const meanRgb = (file, crop) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=${crop},scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-']);
  return [...r.stdout.subarray(0, 3)];
};

test('synth_sfx.py writes nine 48 kHz stereo sounds of their lengths, peaking at 0.89 of full scale', () => {
  const out = join(dir, 'sfx');
  py([join(scripts, 'synth_sfx.py'), out]);
  const want = { 'synth whoosh short': 0.4, 'synth whoosh medium': 0.7, 'synth whoosh long': 1.1, 'synth pop': 0.16, 'synth tick': 0.05,
    'synth thud': 0.8, 'synth shutter': 0.09, 'synth riser': 2.4, 'synth air bed': 4.0 };
  assert.deepEqual(readdirSync(out).sort(), Object.keys(want).map(n => n + '.wav').sort());
  for (const [name, seconds] of Object.entries(want)) {
    const b = readFileSync(join(out, name + '.wav'));
    assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.toString('ascii', 8, 12), 'WAVE');
    const [format, channels, rate, bits] = [b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt16LE(34)];
    assert.deepEqual([format, channels, rate, bits], [1, 2, 48000, 16], name);
    assert.equal(b.toString('ascii', 36, 40), 'data');
    const frames = b.readUInt32LE(40) / 4;
    assert.equal(frames, Math.floor(seconds * 48000), name);
    let peak = 0;
    for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
    assert.ok(Math.abs(peak / 32767 - 0.89) < 0.005, `${name} peaks at ${(peak / 32767).toFixed(3)}`);
  }
});

test('contact_sheet.py lays stills out in time order, numbers compared as numbers, a second still at a time after the first', () => {
  const stills = join(dir, 'stills');
  mkdirSync(stills);
  // 2.00 before 10.00 (by name 10.00 would come first), and 2.00-2 is the second still at 2 s
  for (const [file, colour] of [['10.00.png', 'white'], ['2.00-2.png', 'blue'], ['0.50.png', 'red'], ['2.00.png', 'lime'], ['notes.txt', null]]) {
    if (!colour) { writeFileSync(join(stills, file), 'not a still'); continue; }
    const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=64x36`, '-frames:v', '1', '-y', join(stills, file)]);
    assert.equal(r.status, 0, String(r.stderr));
  }
  const sheet = join(dir, 'sheet.jpg');
  assert.match(py([join(scripts, 'contact_sheet.py'), stills, sheet, '--cols', '2', '--width', '100']), /4 stills, 2 per row/);
  const size = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', sheet], { encoding: 'utf8' }).stdout.trim();
  assert.equal(size, '212,124');   // 2 tiles of 100 x 56 a row, 4 px between and round them
  const tile = n => meanRgb(sheet, `40:20:${4 + (n % 2) * 104 + 30}:${4 + Math.floor(n / 2) * 60 + 28}`);   // below the label
  const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 12);
  for (const [n, want] of [[0, [255, 0, 0]], [1, [0, 255, 0]], [2, [0, 0, 255]], [3, [255, 255, 255]]]) assert.ok(near(tile(n), want), `tile ${n}: ${tile(n)}`);
});

test('split.py cuts a picture into one layer per polygon and a base, which stack back into the picture', () => {
  const art = join(dir, 'card.png');
  py(['-c', `
import sys
from PIL import Image
im = Image.new('RGBA', (40, 20))
im.putdata([(x * 6, y * 12, 200, 255 if x < 36 else 0) for y in range(20) for x in range(40)])
im.save(sys.argv[1])`, art]);
  const out = py([join(scripts, 'split.py'), art, JSON.stringify({ left: [[0, 0], [9, 0], [9, 19], [0, 19]], right: [[20, 0], [29, 0], [29, 19], [20, 19]] })]);
  assert.match(out, /card-left\.png, card-right\.png, card-base\.png/);
  const check = JSON.parse(py(['-c', `
import sys, json
from PIL import Image
art, left, right, base = (Image.open(p).convert('RGBA') for p in sys.argv[1:5])
stack = Image.alpha_composite(Image.alpha_composite(base, left), right)
seen = lambda im: sorted({x for x in range(40) for y in range(20) if im.getpixel((x, y))[3]})
print(json.dumps({ 'same': list(stack.getdata()) == list(art.getdata()), 'size': list(left.size), 'left': seen(left), 'right': seen(right), 'base': seen(base) }))`,
  art, ...['left', 'right', 'base'].map(n => join(dir, `card-${n}.png`))]));
  assert.ok(check.same, 'the layers stack back into the picture');
  assert.deepEqual(check.size, [40, 20], 'every layer keeps the picture size');
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  assert.deepEqual(check.left, range(0, 9)); assert.deepEqual(check.right, range(20, 29));
  assert.deepEqual(check.base, [...range(10, 19), ...range(30, 35)], 'the base has the rest, and nothing where the picture is transparent');
});

test('palette.py finds the main colours of the opaque pixels, and check measures what is off the palette', () => {
  const img = join(dir, 'ref.png');
  // 75 rows orange, 25 rows blue, and 20 transparent green rows that must not count
  py(['-c', `
import sys
from PIL import Image
im = Image.new('RGBA', (100, 120))
im.putdata([(0xE8, 0x74, 0x3B, 255) if y < 75 else (0x2C, 0x6F, 0xE0, 255) if y < 100 else (0, 255, 0, 0) for y in range(120) for x in range(100)])
im.save(sys.argv[1])`, img]);
  const lines = py([join(assetScripts, 'palette.py'), img, '--k', '2']).trim().split(/\r?\n/);
  assert.deepEqual(lines.map(l => l.replace(/\s+/g, ' ')), ['#E8743B 75.0%', '#2C6FE0 25.0%']);
  const tokens = (file, color) => { writeFileSync(join(dir, file), JSON.stringify({ color })); return join(dir, file); };
  assert.match(py([join(assetScripts, 'palette.py'), 'check', tokens('both.json', { brand: { orange: '#E8743B' }, accents: ['#2C6FE0'] }), img]), /ref\.png: 0\.0% off palette/);
  assert.match(py([join(assetScripts, 'palette.py'), 'check', tokens('one.json', { brand: '#E8743B' }), img]), /ref\.png: 25\.0% off palette/);
  mkdirSync(join(dir, 'no-refs'));   // a folder without pictures
  const empty = spawnSync(python, [join(assetScripts, 'palette.py'), join(dir, 'no-refs')], { encoding: 'utf8' });
  assert.notEqual(empty.status, 0); assert.match(empty.stderr, /no images/); assert.doesNotMatch(empty.stderr, /Traceback/);
});
