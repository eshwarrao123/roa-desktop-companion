import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import {
  ASSET_FILENAME_PATTERN,
  CHARACTER_ID_PATTERN,
  CharacterManifest,
  CharacterSource,
  NormalizedCharacterManifest,
  normalizeCharacterManifest,
  parseCharacterManifest,
} from '@shared/types/pet';
import { SettingsStore, getSettingsStore } from './settings-store';

export type CharacterPackStatus = 'ok' | 'degraded' | 'invalid';

export interface RegisteredCharacterRecord {
  id: string;
  source: CharacterSource;
  baseDir: string;
  manifest: NormalizedCharacterManifest | null;
  status: CharacterPackStatus;
  missingFiles: string[];
  diagnostics: string[];
  allowlistedFiles: ReadonlySet<string>;
}

export type AssetResolutionResult =
  | { ok: true; fullPath: string }
  | { ok: false; status: 403 | 404; message: string };

/**
 * Checks that `fileName` refers to a regular file located strictly inside `baseDir`
 * without escaping via symlinks or traversal (Windows case-safe comparison).
 */
function checkContainedRegularFile(
  baseDir: string,
  fileName: string
): { ok: true; fullPath: string } | { ok: false; status: 403 | 404; message: string } {
  if (!ASSET_FILENAME_PATTERN.test(fileName)) {
    return { ok: false, status: 403, message: 'Disallowed asset filename' };
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(baseDir);
  } catch {
    return { ok: false, status: 404, message: 'Character directory not found' };
  }

  const candidate = path.join(realRoot, fileName);

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch {
    return { ok: false, status: 404, message: 'Asset not found' };
  }

  let realFile: string;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    return { ok: false, status: 404, message: 'Asset not found' };
  }

  const rootForCompare = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const fileForCompare = process.platform === 'win32' ? realFile.toLowerCase() : realFile;
  const rel = path.relative(rootForCompare, fileForCompare);

  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, status: 403, message: 'Asset path escapes character directory' };
  }

  // Also reject symlinks that stay inside or point elsewhere — packs must contain regular files.
  if (lstat.isSymbolicLink()) {
    return { ok: false, status: 403, message: 'Symbolic links are not permitted' };
  }

  let targetStat: fs.Stats;
  try {
    targetStat = fs.statSync(realFile);
  } catch {
    return { ok: false, status: 404, message: 'Asset not found' };
  }

  if (!targetStat.isFile()) {
    return { ok: false, status: 403, message: 'Asset is not a regular file' };
  }

  return { ok: true, fullPath: realFile };
}

/**
 * Safe, backward-compatible renderer-facing extension of CharacterManifest.
 * Never exposes `baseDir`, absolute filesystem paths, allowlists, or internal registry state.
 */
export interface RendererCharacterManifest extends CharacterManifest {
  packStatus: CharacterPackStatus;
  previewAvailable: boolean;
  normalized?: NormalizedCharacterManifest;
}

/**
 * Projects a NormalizedCharacterManifest back to the legacy-compatible
 * CharacterManifest shape consumed by existing IPC handlers and renderer views,
 * plus safe read-only pack-health metadata for M21.2d fallback gating.
 * Never fabricates missing `author` or `license` metadata and never exposes paths.
 */
function toLegacyCompatibleManifest(
  normalized: NormalizedCharacterManifest,
  packStatus: CharacterPackStatus,
  missingFiles: readonly string[]
): RendererCharacterManifest {
  const animations: CharacterManifest['animations'] = {};
  for (const [key, anim] of Object.entries(normalized.animations)) {
    animations[key] = {
      file: anim.file,
      frames: anim.frames,
      frameRate: Math.max(1, Math.round(anim.frameRate)),
      loop: anim.loop,
      ...(anim.frameSize ? { frameSize: { ...anim.frameSize } } : {}),
    };
  }

  return {
    id: normalized.id,
    name: normalized.name,
    version: normalized.version,
    author: normalized.attribution.author ?? '',
    description: normalized.description,
    preview: normalized.preview,
    ...(normalized.personality
      ? {
          personality: {
            playful: normalized.personality.playful ?? 0.5,
            calm: normalized.personality.calm ?? 0.5,
            ...(normalized.personality.energetic !== undefined
              ? { energetic: normalized.personality.energetic }
              : {}),
            ...(normalized.personality.curious !== undefined
              ? { curious: normalized.personality.curious }
              : {}),
            ...(normalized.personality.sarcastic !== undefined
              ? { sarcastic: normalized.personality.sarcastic }
              : {}),
          },
        }
      : {}),
    animations,
    moods: [...normalized.supportedMoods],
    ...(normalized.behaviors
      ? {
          behaviors: {
            ...(normalized.behaviors.idleIntervalMs
              ? { idleIntervalMs: [...normalized.behaviors.idleIntervalMs] as [number, number] }
              : {}),
            ...(normalized.behaviors.walkProbability !== undefined
              ? { walkProbability: normalized.behaviors.walkProbability }
              : {}),
            ...(normalized.behaviors.walkDistancePx
              ? { walkDistancePx: [...normalized.behaviors.walkDistancePx] as [number, number] }
              : {}),
            ...(normalized.behaviors.speechIntervalMs
              ? { speechIntervalMs: [...normalized.behaviors.speechIntervalMs] as [number, number] }
              : {}),
          },
        }
      : {}),
    packStatus,
    previewAvailable: !missingFiles.includes(normalized.preview),
    normalized,
  };
}

function createMinimalFallbackManifest(): RendererCharacterManifest {
  return {
    id: 'roa-cat',
    name: 'Roa Cat',
    version: '1.0.0',
    author: '',
    description: 'Default fallback companion metadata (no valid packs loaded).',
    preview: 'preview.png',
    animations: {
      idle: { file: 'idle.png', frames: 4, frameRate: 4, loop: true },
    },
    moods: ['idle'],
    packStatus: 'invalid',
    previewAvailable: false,
  };
}

export class CharacterRegistry {
  private records: Map<string, RegisteredCharacterRecord> = new Map();
  private characters: Map<string, CharacterManifest> = new Map();
  private settingsStore: SettingsStore;
  private changeListeners: Set<(character: CharacterManifest) => void> = new Set();
  private readonly basePath: string;

  constructor(settingsStore?: SettingsStore, basePath?: string) {
    this.settingsStore = settingsStore ?? getSettingsStore();
    this.basePath =
      basePath ??
      (app && app.isPackaged
        ? path.join(process.resourcesPath, 'assets', 'characters')
        : path.join(process.cwd(), 'assets', 'characters'));
    this.loadBuiltinCharacters();
  }

  private loadBuiltinCharacters(): void {
    if (!fs.existsSync(this.basePath)) {
      console.warn(`[CharacterRegistry] Built-in characters directory not found: ${this.basePath}`);
      return;
    }

    const entries = fs.readdirSync(this.basePath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const dirName = entry.name;
      const charDir = path.join(this.basePath, dirName);
      const manifestPath = path.join(charDir, 'manifest.json');

      if (!fs.existsSync(manifestPath)) {
        this.records.set(dirName, {
          id: dirName,
          source: 'builtin',
          baseDir: charDir,
          manifest: null,
          status: 'invalid',
          missingFiles: ['manifest.json'],
          diagnostics: [`Missing manifest.json in '${dirName}'`],
          allowlistedFiles: new Set(),
        });
        continue;
      }

      this.loadPackDirectory(dirName, charDir, manifestPath, 'builtin');
    }
  }

  private loadPackDirectory(
    dirName: string,
    charDir: string,
    manifestPath: string,
    source: CharacterSource
  ): void {
    const diagnostics: string[] = [];

    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (err) {
      const msg = `Malformed JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`;
      diagnostics.push(msg);
      console.error(`[CharacterRegistry] ${dirName}: ${msg}`);
      this.records.set(dirName, {
        id: dirName,
        source,
        baseDir: charDir,
        manifest: null,
        status: 'invalid',
        missingFiles: [],
        diagnostics,
        allowlistedFiles: new Set(),
      });
      return;
    }

    // Parse with M21.2a dispatcher (legacy v1 or strict v2; rejects unsupported versions)
    // and normalize purely in memory without modifying disk or inventing attribution.
    let normalized: NormalizedCharacterManifest;
    try {
      parseCharacterManifest(raw);
      normalized = normalizeCharacterManifest(raw);
    } catch (err) {
      const msg = `Manifest validation failed: ${err instanceof Error ? err.message : String(err)}`;
      diagnostics.push(msg);
      console.error(`[CharacterRegistry] ${dirName}: ${msg}`);
      this.records.set(dirName, {
        id: dirName,
        source,
        baseDir: charDir,
        manifest: null,
        status: 'invalid',
        missingFiles: [],
        diagnostics,
        allowlistedFiles: new Set(),
      });
      return;
    }

    // Verify safe id and exact directory-name match
    if (!CHARACTER_ID_PATTERN.test(normalized.id) || normalized.id !== dirName) {
      const msg = `Manifest id '${normalized.id}' does not match directory name '${dirName}'`;
      diagnostics.push(msg);
      console.error(`[CharacterRegistry] ${dirName}: ${msg}`);
      this.records.set(dirName, {
        id: dirName,
        source,
        baseDir: charDir,
        manifest: null,
        status: 'invalid',
        missingFiles: [],
        diagnostics,
        allowlistedFiles: new Set(),
      });
      return;
    }

    // Build strict asset allowlist from manifest preview + declared animation files only
    const allowlisted = new Set<string>();
    const missingFiles: string[] = [];

    const checkAsset = (fileName: string, label: string): void => {
      if (!ASSET_FILENAME_PATTERN.test(fileName)) {
        diagnostics.push(`${label}: disallowed filename '${fileName}'`);
        missingFiles.push(fileName);
        return;
      }
      allowlisted.add(fileName);
      const check = checkContainedRegularFile(charDir, fileName);
      if (!check.ok) {
        diagnostics.push(`${label} ('${fileName}'): ${check.message}`);
        if (!missingFiles.includes(fileName)) {
          missingFiles.push(fileName);
        }
      }
    };

    checkAsset(normalized.preview, 'preview');
    for (const [animKey, animDef] of Object.entries(normalized.animations)) {
      checkAsset(animDef.file, `animations.${animKey}`);
    }

    const status: CharacterPackStatus = missingFiles.length === 0 ? 'ok' : 'degraded';
    if (status === 'degraded') {
      console.warn(
        `[CharacterRegistry] Pack '${normalized.id}' loaded as degraded (${missingFiles.length} missing/invalid asset(s)): ${missingFiles.join(', ')}`
      );
    }

    const record: RegisteredCharacterRecord = {
      id: normalized.id,
      source, // trusted registry metadata assigned from scan root, never from manifest
      baseDir: charDir,
      manifest: normalized,
      status,
      missingFiles,
      diagnostics,
      allowlistedFiles: allowlisted,
    };

    this.records.set(normalized.id, record);
    this.characters.set(
      normalized.id,
      toLegacyCompatibleManifest(normalized, status, missingFiles)
    );
  }

  public getRecord(id: string): RegisteredCharacterRecord | null {
    return this.records.get(id) ?? null;
  }

  public listRecords(): RegisteredCharacterRecord[] {
    return Array.from(this.records.values());
  }

  /**
   * Resolves a requested filename strictly against a registered character pack's
   * manifest allowlist and filesystem containment rules.
   */
  public resolveAllowedAssetPath(characterId: string, fileName: string): AssetResolutionResult {
    const record = this.records.get(characterId);
    if (!record || record.status === 'invalid' || !record.manifest) {
      return { ok: false, status: 404, message: 'Character not found' };
    }

    if (!record.allowlistedFiles.has(fileName)) {
      return { ok: false, status: 403, message: 'Asset is not in character manifest allowlist' };
    }

    return checkContainedRegularFile(record.baseDir, fileName);
  }

  public get(id: string): CharacterManifest | null {
    return this.characters.get(id) ?? null;
  }

  public getActive(): CharacterManifest {
    const activeId = this.settingsStore.get('pet.activeCharacterId');
    const requested = this.characters.get(activeId);
    const requestedRecord = this.records.get(activeId);
    if (requested && requestedRecord && requestedRecord.status !== 'invalid') {
      return requested;
    }

    // Prefer healthy ('ok') built-in roa-cat first
    const catRecord = this.records.get('roa-cat');
    if (catRecord && catRecord.status === 'ok') {
      return this.characters.get('roa-cat')!;
    }

    // Next: any healthy ('ok') built-in character
    for (const record of this.records.values()) {
      if (record.source === 'builtin' && record.status === 'ok') {
        return this.characters.get(record.id)!;
      }
    }

    // Next: degraded roa-cat if present
    const degradedCat = this.characters.get('roa-cat');
    if (degradedCat) {
      return degradedCat;
    }

    // Next: first non-invalid registered character
    const firstValid = this.characters.values().next().value;
    return firstValid ?? createMinimalFallbackManifest();
  }

  public setActive(id: string): CharacterManifest {
    const character = this.characters.get(id);
    const record = this.records.get(id);
    if (!character || !record || record.status === 'invalid') {
      throw new Error(`Character with ID "${id}" not found.`);
    }

    this.settingsStore.set('pet.activeCharacterId', id);
    console.log(`[CharacterRegistry] Switched active character to "${character.name}" (${id})`);

    for (const listener of this.changeListeners) {
      try {
        listener(character);
      } catch (err) {
        console.error('[CharacterRegistry] Error in change listener:', err);
      }
    }

    return character;
  }

  public onCharacterChanged(listener: (character: CharacterManifest) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  public list(): CharacterManifest[] {
    return Array.from(this.characters.values());
  }
}

let characterRegistryInstance: CharacterRegistry | null = null;

export function getCharacterRegistry(settingsStore?: SettingsStore): CharacterRegistry {
  if (!characterRegistryInstance || settingsStore) {
    characterRegistryInstance = new CharacterRegistry(settingsStore);
  }
  return characterRegistryInstance;
}
