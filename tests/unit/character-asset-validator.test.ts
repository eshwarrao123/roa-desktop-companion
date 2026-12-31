import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
  PET_ANIMATIONS,
  inspectImageBuffer,
  validateCharacterPack,
  validateCharacterDirectory,
  parseCliArgs,
} from '../../scripts/validate-character-assets.mjs';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roa-asset-val-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, 4, 'ascii');
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}
function makePng(width: number, height: number, colorType: 2 | 6, noisy = false): Buffer {
  const channels = colorType === 6 ? 4 : 3;
  const raw = Buffer.alloc(height * (1 + width * channels));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * channels);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * channels;
      if (noisy) {
        // Deterministic pseudo-random pixels so release-mode file exceeds 2 KiB stub floor
        raw[i] = (x * 73 + y * 37) & 0xff;
        raw[i + 1] = (x * 19 + y * 97) & 0xff;
        raw[i + 2] = (x * 53 + y * 11) & 0xff;
        if (channels === 4) raw[i + 3] = (x + y) % 2 === 0 ? 255 : 180;
      } else {
        raw[i] = 145;
        raw[i + 1] = 196;
        raw[i + 2] = 160;
        if (channels === 4) raw[i + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeFullPack(
  rootDir: string,
  id: string,
  overrides: {
    manifestPatch?: Record<string, unknown>;
    noisy?: boolean;
    omitStates?: string[];
  } = {}
): string {
  const charDir = path.join(rootDir, id);
  fs.mkdirSync(charDir, { recursive: true });
  const noisy = overrides.noisy ?? false;
  const omit = new Set(overrides.omitStates ?? []);

  fs.writeFileSync(path.join(charDir, 'preview.png'), makePng(64, 64, 6, noisy));
  const animations: Record<string, unknown> = {};
  for (const state of PET_ANIMATIONS) {
    if (omit.has(state)) continue;
    const file = `${state}.png`;
    fs.writeFileSync(path.join(charDir, file), makePng(128, 64, 6, noisy));
    animations[state] = {
      file,
      frames: 2,
      frameRate: 4,
      loop: true,
    };
  }

  const manifest = {
    schemaVersion: 2,
    id,
    name: 'Temp Pack',
    description: 'Temporary pack for validator tests.',
    author: 'Test Creator',
    license: 'CC-BY-4.0',
    version: '1.0.0',
    preview: 'preview.png',
    sprite: {
      frameWidth: 64,
      frameHeight: 64,
      pixelRatio: 2,
      layout: 'horizontal',
      anchor: { x: 0.5, y: 0.92 },
      defaultFacing: 'right',
    },
    supportedMoods: ['idle'],
    animations,
    ...(overrides.manifestPatch ?? {}),
  };

  fs.writeFileSync(path.join(charDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return charDir;
}

describe('CLI Argument Parsing', () => {
  it('accepts --mode=fixtures and --mode=release only', () => {
    expect(parseCliArgs(['--mode=fixtures'])).toEqual({ ok: true, mode: 'fixtures' });
    expect(parseCliArgs(['--mode=release'])).toEqual({ ok: true, mode: 'release' });
    expect(parseCliArgs([]).ok).toBe(false);
    expect(parseCliArgs(['--mode=invalid']).ok).toBe(false);
    expect(parseCliArgs(['--mode=fixtures', '--extra']).ok).toBe(false);
    expect(parseCliArgs(['--mode=fixtures', '--mode=release']).ok).toBe(false);
  });
});

describe('Binary Image Inspection', () => {
  it('accepts valid RGBA PNG with full CRC and zlib verification', () => {
    const png = makePng(128, 64, 6, false);
    const info = inspectImageBuffer(png, 'png');
    expect(info.ok).toBe(true);
    expect(info.format).toBe('png');
    expect(info.width).toBe(128);
    expect(info.height).toBe(64);
    expect(info.hasAlpha).toBe(true);
  });

  it('rejects opaque RGB PNG as missing alpha', () => {
    const png = makePng(64, 64, 2, false);
    const info = inspectImageBuffer(png, 'png');
    expect(info.ok).toBe(true);
    expect(info.hasAlpha).toBe(false);
  });

  it('rejects corrupt/truncated PNG and extension mismatch', () => {
    const png = makePng(64, 64, 6, false);
    expect(inspectImageBuffer(png.subarray(0, png.length - 10), 'png').ok).toBe(false);
    expect(inspectImageBuffer(png, 'webp').ok).toBe(false);
    expect(inspectImageBuffer(Buffer.from('not an image at all'), 'png').ok).toBe(false);
  });

  it('accepts genuine lossless RGBA WebP and notes pure-Node verification limit', () => {
    const fixtureWebp = path.join(
      __dirname,
      '../fixtures/character-assets/synthetic-webp-fixture/idle.webp'
    );
    const buf = fs.readFileSync(fixtureWebp);
    const info = inspectImageBuffer(buf, 'webp');
    expect(info.ok).toBe(true);
    expect(info.format).toBe('webp');
    expect(info.width).toBe(128);
    expect(info.height).toBe(64);
    expect(info.hasAlpha).toBe(true);
    expect(info.verificationLevel).toBe('container-chunk-header-only');
    expect(info.limitation).toBeTruthy();
  });

  it('rejects fake/truncated WebP that only starts with RIFF/WEBP', () => {
    const fake = Buffer.from('RIFF\x20\x00\x00\x00WEBPfakebytes1234567890');
    expect(inspectImageBuffer(fake, 'webp').ok).toBe(false);
  });
});

describe('validateCharacterPack & validateCharacterDirectory', () => {
  it('validates the repository synthetic fixtures in fixtures mode', () => {
    const fixturesRoot = path.join(__dirname, '../fixtures/character-assets');
    const result = validateCharacterDirectory(fixturesRoot, 'fixtures');
    expect(result.ok).toBe(true);
    expect(result.packs.length).toBeGreaterThanOrEqual(2);
  });

  it('accepts small valid synthetic pack in fixtures mode but rejects stub sizes in release mode', () => {
    const root = createTempDir();
    const charDir = writeFullPack(root, 'tiny-pack', { noisy: false });

    const fixtureRes = validateCharacterPack(charDir, 'fixtures');
    expect(fixtureRes.ok).toBe(true);

    const releaseRes = validateCharacterPack(charDir, 'release');
    expect(releaseRes.ok).toBe(false);
    expect(releaseRes.errors.some((e: string) => e.includes('below release minimum'))).toBe(true);
  });

  it('accepts a complete valid high-entropy pack in release mode', () => {
    const root = createTempDir();
    const charDir = writeFullPack(root, 'release-ok', { noisy: true });
    const res = validateCharacterPack(charDir, 'release');
    expect(res.ok).toBe(true);
  });

  it('rejects missing canonical animation states in release mode', () => {
    const root = createTempDir();
    const charDir = writeFullPack(root, 'missing-state', {
      noisy: true,
      omitStates: ['sad', 'excited'],
    });
    const res = validateCharacterPack(charDir, 'release');
    expect(res.ok).toBe(false);
    expect(res.errors.some((e: string) => e.includes("'sad'"))).toBe(true);
    expect(res.errors.some((e: string) => e.includes("'excited'"))).toBe(true);
  });

  it('rejects unresolved author/license placeholders in release mode', () => {
    const root = createTempDir();
    const charDir = writeFullPack(root, 'bad-license', {
      noisy: true,
      manifestPatch: {
        author: 'TBD — confirm owner',
        license: 'UNRESOLVED — rights pending',
      },
    });
    const res = validateCharacterPack(charDir, 'release');
    expect(res.ok).toBe(false);
    expect(res.errors.some((e: string) => e.includes('manifest.author'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('manifest.license'))).toBe(true);
  });

  it('rejects wrong dimensions, missing alpha, missing files, and unsafe paths', () => {
    const root = createTempDir();
    const charDir = writeFullPack(root, 'bad-images', { noisy: true });

    // Overwrite idle.png with wrong dimensions
    fs.writeFileSync(path.join(charDir, 'idle.png'), makePng(64, 64, 6, true));
    // Overwrite happy.png with opaque RGB (missing alpha)
    fs.writeFileSync(path.join(charDir, 'happy.png'), makePng(128, 64, 2, true));
    // Delete sad.png
    fs.rmSync(path.join(charDir, 'sad.png'));

    const res = validateCharacterPack(charDir, 'release');
    expect(res.ok).toBe(false);
    expect(res.errors.some((e: string) => e.includes('dimension mismatch'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('missing alpha'))).toBe(true);
    expect(res.errors.some((e: string) => e.includes('Missing referenced asset file'))).toBe(true);

    // Unsafe path traversal in manifest
    const traversalDir = writeFullPack(root, 'bad-path', {
      noisy: true,
      manifestPatch: { preview: '../escape.png' },
    });
    expect(validateCharacterPack(traversalDir, 'fixtures').ok).toBe(false);
  });

  it('rejects directory/id mismatch and duplicate ids across packs', () => {
    const root = createTempDir();
    const mismatchDir = writeFullPack(root, 'dir-a', {
      noisy: true,
      manifestPatch: { id: 'dir-b' },
    });
    expect(validateCharacterPack(mismatchDir, 'release').ok).toBe(false);

    const dupRoot = createTempDir();
    writeFullPack(dupRoot, 'same-id', { noisy: true });
    writeFullPack(dupRoot, 'other-dir', {
      noisy: true,
      manifestPatch: { id: 'same-id' },
    });
    const dupRes = validateCharacterDirectory(dupRoot, 'release');
    expect(dupRes.ok).toBe(false);
    expect(dupRes.errors.some((e: string) => e.includes('Duplicate character id'))).toBe(true);
  });

  it('CLI exits non-zero on invalid args and release failure on current repo assets', () => {
    const script = path.join(__dirname, '../../scripts/validate-character-assets.mjs');
    expect(() => execFileSync(process.execPath, [script], { stdio: 'pipe' })).toThrow();
    expect(() =>
      execFileSync(process.execPath, [script, '--mode=release'], { stdio: 'pipe' })
    ).toThrow();
    expect(() =>
      execFileSync(process.execPath, [script, '--mode=fixtures'], { stdio: 'pipe' })
    ).not.toThrow();
  });
});
