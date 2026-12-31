import fs from 'node:fs/promises';
import { app, protocol, session, type Session } from 'electron';
import { ASSET_FILENAME_PATTERN, CHARACTER_ID_PATTERN } from '@shared/types/pet';
import type { CharacterRegistry } from './character-registry';

export const ROA_ASSET_SCHEME = 'roa-asset';

/**
 * Least-privilege custom-scheme flags verified empirically on Electron 31.7.7.
 * Both dev (`http://127.0.0.1:<port>`) and packaged (`file://`) origins succeed
 * for <img>, untainted canvas readback, fetch(), and createImageBitmap() WITHOUT
 * `corsEnabled: true` or `bypassCSP: true`.
 */
export const ROA_ASSET_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
} as const;

const CACHE_CONTROL_HEADER = 'private, max-age=3600';
const ALLOWED_METHODS = new Set(['GET', 'HEAD']);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
};

let schemeRegistered = false;
const handledSessions = new WeakSet<Session>();

/**
 * Registers the `roa-asset` scheme as privileged.
 * Must be called synchronously ONCE before Electron emits the `ready` event.
 */
export function registerRoaAssetScheme(): void {
  if (schemeRegistered) {
    return;
  }
  if (app && typeof app.isReady === 'function' && app.isReady()) {
    throw new Error(
      '[RoaAssetProtocol] Cannot call registerSchemesAsPrivileged after app is ready.'
    );
  }
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ROA_ASSET_SCHEME,
      privileges: { ...ROA_ASSET_PRIVILEGES },
    },
  ]);
  schemeRegistered = true;
}

export type ParsedAssetRequest =
  | {
      ok: true;
      method: 'GET' | 'HEAD';
      characterId: string;
      fileName: string;
      mimeType: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 405;
      message: string;
    };

/**
 * Strictly parses and validates an incoming `roa-asset://<characterId>/<filename>` request.
 * Checks the RAW URL string before `new URL()` normalization so encoded slashes,
 * backslashes, dot segments, null bytes, empty queries, or fragments cannot sneak past.
 */
export function parseRoaAssetRequest(request: {
  url: string;
  method?: string;
}): ParsedAssetRequest {
  const method = (request.method ?? 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return { ok: false, status: 405, message: 'Method Not Allowed' };
  }

  const rawUrl = request.url;
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 512) {
    return { ok: false, status: 400, message: 'Malformed asset URL' };
  }

  // Reject raw null bytes, backslashes, queries, fragments, and percent-encoded separators/dots/nulls
  if (rawUrl.includes('\0') || /%00/i.test(rawUrl)) {
    return { ok: false, status: 403, message: 'Forbidden asset path' };
  }
  if (rawUrl.includes('\\') || /%5c/i.test(rawUrl) || /%2f/i.test(rawUrl)) {
    return { ok: false, status: 403, message: 'Forbidden path separator' };
  }
  if (rawUrl.includes('?') || rawUrl.includes('#')) {
    return { ok: false, status: 400, message: 'Query strings and fragments are not permitted' };
  }
  if (rawUrl.includes('..') || /%2e/i.test(rawUrl)) {
    return { ok: false, status: 403, message: 'Path traversal is not permitted' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, message: 'Malformed asset URL' };
  }

  if (parsed.protocol !== `${ROA_ASSET_SCHEME}:`) {
    return { ok: false, status: 400, message: 'Unsupported protocol scheme' };
  }

  // Enforce exact `roa-asset://<authority>/<single-segment>` structure with no creds or port
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return { ok: false, status: 400, message: 'Unexpected URL authority components' };
  }

  const characterId = parsed.hostname.toLowerCase();
  if (!CHARACTER_ID_PATTERN.test(characterId)) {
    return { ok: false, status: 400, message: 'Invalid character identifier' };
  }

  // Must be exactly `/<filename>` — reject empty, trailing slash, or multiple segments
  const rawAfterScheme = rawUrl.slice(`${ROA_ASSET_SCHEME}://`.length);
  const firstSlash = rawAfterScheme.indexOf('/');
  if (firstSlash === -1) {
    return { ok: false, status: 400, message: 'Missing asset filename' };
  }
  const rawPathPart = rawAfterScheme.slice(firstSlash);
  if (!rawPathPart.startsWith('/') || rawPathPart.length <= 1) {
    return { ok: false, status: 400, message: 'Missing asset filename' };
  }
  const fileName = rawPathPart.slice(1);
  if (fileName.includes('/')) {
    return { ok: false, status: 403, message: 'Multiple path segments are not permitted' };
  }

  if (!ASSET_FILENAME_PATTERN.test(fileName)) {
    return { ok: false, status: 403, message: 'Disallowed asset filename or extension' };
  }

  const ext = fileName.slice(fileName.lastIndexOf('.'));
  const mimeType = MIME_BY_EXT[ext];
  if (!mimeType) {
    return { ok: false, status: 403, message: 'Unsupported asset media type' };
  }

  return {
    ok: true,
    method: method as 'GET' | 'HEAD',
    characterId,
    fileName,
    mimeType,
  };
}

function errorResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Creates the Electron `protocol.handle()` callback backed by a `CharacterRegistry`.
 * Never discloses absolute filesystem paths in HTTP responses.
 */
export function createRoaAssetHandler(
  registry: Pick<CharacterRegistry, 'resolveAllowedAssetPath'>
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const parsed = parseRoaAssetRequest({
      url: request.url,
      method: request.method,
    });

    if (!parsed.ok) {
      return errorResponse(parsed.status, parsed.message);
    }

    const resolution = registry.resolveAllowedAssetPath(parsed.characterId, parsed.fileName);
    if (!resolution.ok) {
      return errorResponse(resolution.status, resolution.message);
    }

    const headers: Record<string, string> = {
      'Content-Type': parsed.mimeType,
      'Cache-Control': CACHE_CONTROL_HEADER,
      'X-Content-Type-Options': 'nosniff',
    };

    if (parsed.method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    try {
      const data = await fs.readFile(resolution.fullPath);
      return new Response(new Uint8Array(data), { status: 200, headers });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return errorResponse(404, 'Asset not found');
      }
      console.error(
        `[RoaAssetProtocol] Failed reading asset ${parsed.characterId}/${parsed.fileName}:`,
        code ?? err
      );
      return errorResponse(500, 'Failed to read asset');
    }
  };
}

/**
 * Installs the `roa-asset://` protocol handler on the specified Electron session
 * (defaulting to `session.defaultSession`, shared by both Pet and Dashboard windows).
 * Safe against duplicate registration on the same session.
 */
export function installRoaAssetProtocolHandler(
  registry: CharacterRegistry,
  targetSession?: Session
): void {
  if (app && typeof app.isReady === 'function' && !app.isReady()) {
    throw new Error(
      '[RoaAssetProtocol] Cannot install protocol handler before app is ready.'
    );
  }

  const sess = targetSession ?? session.defaultSession;
  if (handledSessions.has(sess)) {
    return;
  }

  sess.protocol.handle(ROA_ASSET_SCHEME, createRoaAssetHandler(registry));
  handledSessions.add(sess);
}
