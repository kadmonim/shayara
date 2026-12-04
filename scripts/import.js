// Turns playlist.json into what the phones play: each song cut into short MP3 pieces, plus a manifest.
// A phone cannot hold a decoded 20-minute song in memory, so it plays 10-second pieces back to back.
// Each piece carries half a second of the neighbouring audio on both sides, so the joins are seamless.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'media');
const CACHE = path.join(ROOT, '.cache');
const RATE = 44100;
const BYTES_PER_SECOND = RATE * 4; // 16-bit stereo
const SEG = 10;
const OVERLAP = 0.5;

function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed: ${err.slice(-400)}`))));
    if (input) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

async function pool(items, size, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await worker(items[next++]);
  }));
}

// The metronome: clicks make even a 20 ms offset between two phones audible.
function testTrackPcm() {
  const beat = 0.5;
  const beats = 32;
  const samples = new Float32Array(RATE * beat * beats);
  const scale = [0, 2, 4, 5, 7, 9, 11, 12];
  const add = (startSec, lenSec, freq, amp, decay) => {
    const start = Math.round(startSec * RATE);
    for (let i = 0; i < lenSec * RATE && start + i < samples.length; i++) {
      samples[start + i] += amp * Math.exp((-i / RATE) * decay) * Math.sin((2 * Math.PI * freq * i) / RATE);
    }
  };
  for (let b = 0; b < beats; b++) {
    add(b * beat, 0.04, b % 4 === 0 ? 1760 : 880, 0.6, 90);
    if (b % 4 === 0) add(b * beat, 0.45, 220 * 2 ** (scale[b / 4] / 12), 0.3, 6);
  }
  const pcm = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  return pcm;
}

async function downloadPcm(url, id) {
  fs.mkdirSync(CACHE, { recursive: true });
  const src = path.join(CACHE, id + '.src');
  if (!fs.existsSync(src)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
    fs.writeFileSync(src, Buffer.from(await res.arrayBuffer()));
  }
  const pcmFile = path.join(CACHE, id + '.pcm');
  await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vn', '-f', 's16le', '-ar', String(RATE), '-ac', '2', pcmFile]);
  const pcm = fs.readFileSync(pcmFile);
  fs.rmSync(pcmFile);
  return pcm;
}

async function cut(pcm, dir) {
  const dur = pcm.length / BYTES_PER_SECOND;
  const count = Math.ceil(dur / SEG);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const byteAt = (sec) => Math.min(pcm.length, Math.round(sec * RATE) * 4);
  await pool([...Array(count).keys()], 8, (k) => {
    const piece = pcm.subarray(byteAt(Math.max(0, k * SEG - OVERLAP)), byteAt((k + 1) * SEG + OVERLAP));
    const out = path.join(dir, String(k).padStart(3, '0') + '.mp3');
    return run('ffmpeg', ['-y', '-v', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '128k', out], piece);
  });
  return { dur, count };
}

const slug = (s) => s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

const playlist = JSON.parse(fs.readFileSync(path.join(ROOT, 'playlist.json'), 'utf8'));
const sources = [
  { id: 'sync-test', title: 'Sync test (metronome)', loop: true, pcm: testTrackPcm },
  ...playlist.map((item, i) => {
    const id = String(i + 1).padStart(2, '0') + '-' + slug(item.title);
    return { id, title: item.title, titleHe: item.titleHe, url: item.url, pcm: () => downloadPcm(item.url, id) };
  }),
];

const tracks = [];
for (const source of sources) {
  const dir = path.join(OUT, source.id);
  const infoFile = path.join(dir, 'track.json');
  let info = null;
  try {
    info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  } catch {}
  if (!info || info.url !== (source.url ?? null) || info.seg !== SEG) {
    process.stdout.write(`Importing ${source.title} … `);
    info = { url: source.url ?? null, seg: SEG, ...(await cut(await source.pcm(), dir)) };
    fs.writeFileSync(infoFile, JSON.stringify(info));
    console.log(`${Math.round(info.dur)} s, ${info.count} pieces`);
  } else {
    console.log(`Already imported: ${source.title}`);
  }
  tracks.push({ id: source.id, title: source.title, titleHe: source.titleHe, dur: info.dur, count: info.count, loop: source.loop || undefined });
}

// Remove songs that are no longer in the playlist.
for (const name of fs.readdirSync(OUT)) {
  if (name !== 'manifest.json' && !tracks.some((t) => t.id === name)) fs.rmSync(path.join(OUT, name), { recursive: true });
}

const body = { seg: SEG, overlap: OVERLAP, tracks };
const v = crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 10);
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ v, ...body }));
console.log(`Wrote manifest ${v}: ${tracks.length} tracks, ${Math.round(tracks.reduce((s, t) => s + t.dur, 0) / 60)} minutes.`);
