import { AIProvider, AIChatResult } from './provider.interface';
import {
  AIProviderStatus,
  AIMessage,
  ToolActivity,
  OllamaCapabilityState,
  OllamaModelInfo,
  OllamaInspectionResult,
} from '@shared/types/ai';
import { CharacterManifest } from '@shared/types/pet';
import { ToolRegistry, ToolContext } from '../tools/registry';
import { buildSystemPrompt } from '../system-prompt';

export const OLLAMA_DEFAULT_BASE_URL = 'http://localhost:11434';
export const OLLAMA_TEST_TIMEOUT_MS = 8_000;
export const OLLAMA_DISCOVERY_TIMEOUT_MS = 15_000;
export const OLLAMA_SHOW_TIMEOUT_MS = 15_000;
export const OLLAMA_CHAT_TIMEOUT_MS = 120_000;
export const MAX_OLLAMA_TOOL_ROUNDS = 6;

const ALLOWED_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const KNOWN_EMBEDDING_FAMILIES = new Set([
  'nomic-bert',
  'bert',
  'all-minilm',
]);

const KNOWN_EMBEDDING_NAME_PREFIXES = [
  'nomic-embed',
  'mxbai-embed',
  'all-minilm',
  'snowflake-arctic-embed',
  'bge-',
  'paraphrase-multilingual',
];

export function validateLoopbackBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid Ollama base URL.');
  }

  if (parsed.protocol !== 'http:') {
    throw new Error('Ollama base URL must use http:// on localhost.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Ollama base URL must not contain embedded credentials.');
  }
  if (!ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Ollama base URL is restricted to local loopback addresses.');
  }

  return parsed.origin;
}

class OllamaHttpError extends Error {
  public readonly status: number;
  public readonly bodyText: string;

  constructor(status: number, bodyText: string) {
    super(`Ollama HTTP ${status}${bodyText ? `: ${bodyText}` : ''}`);
    this.name = 'OllamaHttpError';
    this.status = status;
    this.bodyText = bodyText;
  }
}

class OllamaMalformedResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OllamaMalformedResponseError';
  }
}

class OllamaTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OllamaTimeoutError';
  }
}

interface OllamaVersionResponse {
  version?: unknown;
}

interface OllamaTagModelRaw {
  name?: unknown;
  model?: unknown;
  size?: unknown;
  modified_at?: unknown;
  digest?: unknown;
  details?: {
    family?: unknown;
    families?: unknown;
    parameter_size?: unknown;
    quantization_level?: unknown;
  } | null;
}

interface OllamaTagsResponse {
  models?: unknown;
}

interface OllamaShowResponse {
  capabilities?: unknown;
  details?: {
    family?: unknown;
    families?: unknown;
    parameter_size?: unknown;
    quantization_level?: unknown;
  } | null;
  model_info?: Record<string, unknown> | null;
}

interface OllamaToolCallRaw {
  id?: unknown;
  function?: {
    name?: unknown;
    arguments?: unknown;
  } | null;
}

interface OllamaChatMessagePayload {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCallRaw[];
  tool_name?: string;
}

interface OllamaChatResponse {
  model?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
    tool_calls?: unknown;
  } | null;
  done?: unknown;
  done_reason?: unknown;
  error?: unknown;
}

interface CachedCapability {
  digest?: string;
  toolSupport: OllamaCapabilityState;
  chatCapable: boolean | 'unknown';
  isEmbeddingOnly: boolean;
}

function extractNestedErrorCode(err: unknown): string | undefined {
  let current: any = err;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    if (typeof current.code === 'string' && current.code) {
      return current.code;
    }
    current = current.cause;
  }
  return undefined;
}

function isToolUnsupportedHttpError(err: unknown): boolean {
  if (!(err instanceof OllamaHttpError)) {
    return false;
  }
  if (err.status !== 400) {
    return false;
  }
  const body = err.bodyText.toLowerCase();
  return body.includes('does not support tools') || body.includes('tools are not supported');
}

function isModelNotFoundError(err: unknown): boolean {
  if (!(err instanceof OllamaHttpError)) {
    return false;
  }
  if (err.status === 404) {
    return true;
  }
  const body = err.bodyText.toLowerCase();
  return body.includes('model') && body.includes('not found');
}

interface ClassifiedOllamaError {
  status: AIProviderStatus;
  sanitizedLog: string;
  userMessage: string;
}

function classifyOllamaError(err: unknown, contextLabel: string): ClassifiedOllamaError {
  const errCode = extractNestedErrorCode(err);
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = msg.toLowerCase();

  if (err instanceof OllamaTimeoutError || (err instanceof Error && err.name === 'AbortError') || errCode === 'ETIMEDOUT' || errCode === 'UND_ERR_CONNECT_TIMEOUT' || lower.includes('timed out')) {
    return {
      status: 'temporarily_unavailable',
      sanitizedLog: `${contextLabel}: timeout`,
      userMessage: 'Local Ollama request timed out. Larger models may take longer to respond — please try again.',
    };
  }

  if (
    errCode === 'ECONNREFUSED' ||
    errCode === 'ENOTFOUND' ||
    errCode === 'EHOSTUNREACH' ||
    errCode === 'ECONNRESET' ||
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('failed to fetch')
  ) {
    return {
      status: 'offline',
      sanitizedLog: `${contextLabel}: connection refused / server not running`,
      userMessage: `Ollama is not running or unreachable at ${OLLAMA_DEFAULT_BASE_URL}. Start Ollama and try again.`,
    };
  }

  if (err instanceof OllamaMalformedResponseError) {
    return {
      status: 'error',
      sanitizedLog: `${contextLabel}: malformed response (${err.message})`,
      userMessage: 'Received an unexpected response format from the local Ollama server.',
    };
  }

  if (isModelNotFoundError(err)) {
    return {
      status: 'error',
      sanitizedLog: `${contextLabel}: model not found (HTTP ${(err as OllamaHttpError).status})`,
      userMessage: 'The selected Ollama model was not found on the local server. Refresh your models and verify it is installed.',
    };
  }

  if (err instanceof OllamaHttpError) {
    if (err.status >= 500) {
      return {
        status: 'temporarily_unavailable',
        sanitizedLog: `${contextLabel}: Ollama server error HTTP ${err.status}`,
        userMessage: `Local Ollama server error (HTTP ${err.status}). Please check the Ollama runtime and try again.`,
      };
    }
    return {
      status: 'error',
      sanitizedLog: `${contextLabel}: invalid request HTTP ${err.status}`,
      userMessage: `Local Ollama rejected the request (HTTP ${err.status}).`,
    };
  }

  return {
    status: 'error',
    sanitizedLog: `${contextLabel}: ${msg || 'unknown error'}`,
    userMessage: 'Unable to communicate with local Ollama. Check that Ollama is running and try again.',
  };
}

function detectEmbeddingHeuristic(modelName: string, family?: string, families?: string[]): boolean {
  const lowerName = modelName.toLowerCase();
  if (KNOWN_EMBEDDING_NAME_PREFIXES.some((prefix) => lowerName.startsWith(prefix))) {
    return true;
  }
  if (family && KNOWN_EMBEDDING_FAMILIES.has(family.toLowerCase())) {
    return true;
  }
  if (Array.isArray(families) && families.some((f) => KNOWN_EMBEDDING_FAMILIES.has(f.toLowerCase()))) {
    return true;
  }
  return false;
}

export class OllamaProvider implements AIProvider {
  public readonly id = 'ollama' as const;
  private readonly baseUrl: string;
  private readonly toolRegistry: ToolRegistry;
  private readonly toolContext: ToolContext;
  private readonly getSelectedModelFn: () => string;

  private lastStatus: AIProviderStatus = 'not_configured';
  private lastServerReachable: boolean | undefined = undefined;
  private lastModelCount: number | undefined = undefined;
  private lastCapability: OllamaCapabilityState | undefined = undefined;
  private capabilityCache: Map<string, CachedCapability> = new Map();

  constructor(
    toolRegistry: ToolRegistry,
    toolContext: ToolContext,
    getSelectedModel: () => string = () => '',
    baseUrl: string = OLLAMA_DEFAULT_BASE_URL
  ) {
    this.toolRegistry = toolRegistry;
    this.toolContext = toolContext;
    this.getSelectedModelFn = getSelectedModel;
    this.baseUrl = validateLoopbackBaseUrl(baseUrl);
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getSelectedModel(): string {
    return (this.getSelectedModelFn() || '').trim();
  }

  public getLastServerReachable(): boolean | undefined {
    return this.lastServerReachable;
  }

  public getLastModelCount(): number | undefined {
    return this.lastModelCount;
  }

  public getLastCapability(): OllamaCapabilityState | undefined {
    return this.lastCapability;
  }

  public clearCapabilityCache(modelName?: string): void {
    if (modelName) {
      this.capabilityCache.delete(modelName);
    } else {
      this.capabilityCache.clear();
    }
  }

  public async isConfigured(): Promise<boolean> {
    return Boolean(this.getSelectedModel());
  }

  public async getStatus(): Promise<AIProviderStatus> {
    if (!this.getSelectedModel() && this.lastStatus === 'connected') {
      return 'not_configured';
    }
    return this.lastStatus;
  }

  private async requestJson<T>(
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown },
    timeoutMs: number
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });

      if (!response.ok) {
        let errBody = '';
        try {
          const text = await response.text();
          try {
            const parsed = JSON.parse(text);
            errBody = typeof parsed?.error === 'string' ? parsed.error : text.slice(0, 200);
          } catch {
            errBody = text.slice(0, 200);
          }
        } catch {
          errBody = '';
        }
        throw new OllamaHttpError(response.status, errBody);
      }

      try {
        return (await response.json()) as T;
      } catch {
        throw new OllamaMalformedResponseError(`Invalid JSON received from ${path}`);
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new OllamaTimeoutError(`Request to ${path} timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  public async getVersion(): Promise<string> {
    const data = await this.requestJson<OllamaVersionResponse>(
      '/api/version',
      { method: 'GET' },
      OLLAMA_TEST_TIMEOUT_MS
    );

    if (!data || typeof data !== 'object' || typeof data.version !== 'string' || !data.version.trim()) {
      throw new OllamaMalformedResponseError('Missing version field in /api/version response.');
    }
    return data.version.trim();
  }

  public async listModels(): Promise<OllamaModelInfo[]> {
    const data = await this.requestJson<OllamaTagsResponse>(
      '/api/tags',
      { method: 'GET' },
      OLLAMA_DISCOVERY_TIMEOUT_MS
    );

    if (!data || typeof data !== 'object' || !Array.isArray(data.models)) {
      throw new OllamaMalformedResponseError('Expected models array in /api/tags response.');
    }

    const discoveredNames = new Set<string>();
    const normalized: OllamaModelInfo[] = [];

    for (const rawEntry of data.models) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const raw = rawEntry as OllamaTagModelRaw;
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      const modelId = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : name;
      if (!name) {
        continue;
      }

      discoveredNames.add(name);
      const digest = typeof raw.digest === 'string' ? raw.digest : undefined;
      const details = raw.details && typeof raw.details === 'object' ? raw.details : undefined;
      const family = typeof details?.family === 'string' ? details.family : undefined;
      const families = Array.isArray(details?.families)
        ? details.families.filter((f): f is string => typeof f === 'string')
        : undefined;

      const cached = this.capabilityCache.get(name);
      let toolSupport: OllamaCapabilityState = 'unknown';
      let chatCapable: boolean | 'unknown' = 'unknown';
      let isEmbeddingOnly = false;

      if (cached && cached.digest === digest) {
        toolSupport = cached.toolSupport;
        chatCapable = cached.chatCapable;
        isEmbeddingOnly = cached.isEmbeddingOnly;
      } else {
        if (cached) {
          this.capabilityCache.delete(name);
        }
        if (detectEmbeddingHeuristic(name, family, families)) {
          toolSupport = 'unsupported';
          chatCapable = false;
          isEmbeddingOnly = true;
        }
      }

      normalized.push({
        name,
        model: modelId,
        size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : undefined,
        modifiedAt: typeof raw.modified_at === 'string' ? raw.modified_at : undefined,
        digest,
        family,
        families,
        parameterSize: typeof details?.parameter_size === 'string' ? details.parameter_size : undefined,
        quantizationLevel:
          typeof details?.quantization_level === 'string' ? details.quantization_level : undefined,
        toolSupport,
        chatCapable,
        isEmbeddingOnly,
      });
    }

    // Evict cached capabilities for models removed from Ollama
    for (const cachedName of this.capabilityCache.keys()) {
      if (!discoveredNames.has(cachedName)) {
        this.capabilityCache.delete(cachedName);
      }
    }

    this.lastModelCount = normalized.length;
    return normalized;
  }

  public async inspectModel(
    modelName: string,
    digest?: string
  ): Promise<{
    toolSupport: OllamaCapabilityState;
    chatCapable: boolean | 'unknown';
    isEmbeddingOnly: boolean;
  }> {
    const trimmed = modelName.trim();
    if (!trimmed) {
      return { toolSupport: 'unknown', chatCapable: false, isEmbeddingOnly: false };
    }

    const cached = this.capabilityCache.get(trimmed);
    if (cached && (!digest || cached.digest === digest)) {
      return {
        toolSupport: cached.toolSupport,
        chatCapable: cached.chatCapable,
        isEmbeddingOnly: cached.isEmbeddingOnly,
      };
    }

    const data = await this.requestJson<OllamaShowResponse>(
      '/api/show',
      { method: 'POST', body: { model: trimmed } },
      OLLAMA_SHOW_TIMEOUT_MS
    );

    if (!data || typeof data !== 'object') {
      throw new OllamaMalformedResponseError('Invalid /api/show response.');
    }

    const details = data.details && typeof data.details === 'object' ? data.details : undefined;
    const family = typeof details?.family === 'string' ? details.family : undefined;
    const families = Array.isArray(details?.families)
      ? details.families.filter((f): f is string => typeof f === 'string')
      : undefined;

    let toolSupport: OllamaCapabilityState = 'unknown';
    let chatCapable: boolean | 'unknown' = 'unknown';
    let isEmbeddingOnly = false;

    if (Array.isArray(data.capabilities)) {
      const caps = data.capabilities
        .filter((c): c is string => typeof c === 'string')
        .map((c) => c.toLowerCase());
      const hasEmbedding = caps.includes('embedding');
      const hasCompletion = caps.includes('completion');

      if (hasEmbedding && !hasCompletion) {
        isEmbeddingOnly = true;
        chatCapable = false;
        toolSupport = 'unsupported';
      } else {
        isEmbeddingOnly = false;
        chatCapable = hasCompletion ? true : 'unknown';
        toolSupport = caps.includes('tools') ? 'supported' : 'unsupported';
      }
    } else if (detectEmbeddingHeuristic(trimmed, family, families)) {
      isEmbeddingOnly = true;
      chatCapable = false;
      toolSupport = 'unsupported';
    }

    this.capabilityCache.set(trimmed, {
      digest,
      toolSupport,
      chatCapable,
      isEmbeddingOnly,
    });

    return { toolSupport, chatCapable, isEmbeddingOnly };
  }

  public async inspectRuntime(overrideModel?: string): Promise<OllamaInspectionResult> {
    const selectedModel = (overrideModel !== undefined ? overrideModel : this.getSelectedModel()).trim();

    let version: string;
    try {
      version = await this.getVersion();
      this.lastServerReachable = true;
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Version check');
      console.error(classified.sanitizedLog);
      this.lastServerReachable = false;
      this.lastStatus = classified.status;
      return {
        reachable: false,
        models: [],
        selectedModel,
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: 'unknown',
        error: classified.userMessage,
        errorCode: classified.status,
      };
    }

    let models: OllamaModelInfo[];
    try {
      models = await this.listModels();
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Model discovery');
      console.error(classified.sanitizedLog);
      this.lastStatus = classified.status;
      return {
        reachable: true,
        version,
        models: [],
        selectedModel,
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: 'unknown',
        error: classified.userMessage,
        errorCode: classified.status,
      };
    }

    if (models.length === 0) {
      this.lastStatus = 'not_configured';
      this.lastCapability = undefined;
      return {
        reachable: true,
        version,
        models: [],
        selectedModel,
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: false,
        error: 'Ollama server is running, but no local models are installed.',
        errorCode: 'not_configured',
      };
    }

    if (!selectedModel) {
      this.lastStatus = 'not_configured';
      this.lastCapability = undefined;
      return {
        reachable: true,
        version,
        models,
        selectedModel: '',
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: 'unknown',
        error: `Ollama server is running (${models.length} model(s) installed). Select a model to finish setup.`,
        errorCode: 'not_configured',
      };
    }

    const installed = models.find((m) => m.name === selectedModel || m.model === selectedModel);
    if (!installed) {
      this.lastStatus = 'error';
      this.lastCapability = undefined;
      return {
        reachable: true,
        version,
        models,
        selectedModel,
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: false,
        error: `Selected Ollama model "${selectedModel}" is not installed on the local server.`,
        errorCode: 'error',
      };
    }

    try {
      const capability = await this.inspectModel(installed.name, installed.digest);
      installed.toolSupport = capability.toolSupport;
      installed.chatCapable = capability.chatCapable;
      installed.isEmbeddingOnly = capability.isEmbeddingOnly;
      this.lastCapability = capability.toolSupport;

      if (capability.isEmbeddingOnly || capability.chatCapable === false) {
        this.lastStatus = 'error';
        return {
          reachable: true,
          version,
          models,
          selectedModel: installed.name,
          selectedModelInstalled: true,
          selectedModelToolSupport: capability.toolSupport,
          selectedModelChatCapable: false,
          error: `Model "${installed.name}" is an embedding-only model and cannot be used for chat.`,
          errorCode: 'error',
        };
      }

      this.lastStatus = 'connected';
      return {
        reachable: true,
        version,
        models,
        selectedModel: installed.name,
        selectedModelInstalled: true,
        selectedModelToolSupport: capability.toolSupport,
        selectedModelChatCapable: capability.chatCapable,
      };
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Model capability check');
      console.error(classified.sanitizedLog);
      this.lastStatus = classified.status;
      return {
        reachable: true,
        version,
        models,
        selectedModel: installed.name,
        selectedModelInstalled: true,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: 'unknown',
        error: classified.userMessage,
        errorCode: classified.status,
      };
    }
  }

  public async testConnection(): Promise<{
    success: boolean;
    error?: string;
    code?: AIProviderStatus;
  }> {
    const inspection = await this.inspectRuntime();
    if (!inspection.reachable || inspection.errorCode) {
      return {
        success: false,
        error: inspection.error || 'Unable to verify local Ollama runtime.',
        code: inspection.errorCode || 'error',
      };
    }

    return { success: true };
  }

  public async chat(
    messages: AIMessage[],
    character: CharacterManifest | null,
    onToolActivity?: (activity: ToolActivity) => void
  ): Promise<AIChatResult> {
    const selectedModel = this.getSelectedModel();
    if (!selectedModel) {
      this.lastStatus = 'not_configured';
      throw new Error('No Ollama model is selected. Please select an installed local model in Settings.');
    }

    // Verify local model availability & capability before sending chat request
    let installedModels: OllamaModelInfo[];
    try {
      installedModels = await this.listModels();
      this.lastServerReachable = true;
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Pre-chat model discovery');
      console.error(classified.sanitizedLog);
      if (classified.status === 'offline') {
        this.lastServerReachable = false;
      }
      this.lastStatus = classified.status;
      throw new Error(classified.userMessage);
    }

    const installed = installedModels.find(
      (m) => m.name === selectedModel || m.model === selectedModel
    );
    if (!installed) {
      this.lastStatus = 'error';
      throw new Error(
        `Selected Ollama model "${selectedModel}" is not installed. Refresh your local model list and select an available model.`
      );
    }

    let toolSupport: OllamaCapabilityState = installed.toolSupport;
    let chatCapable: boolean | 'unknown' = installed.chatCapable ?? 'unknown';
    let isEmbeddingOnly = Boolean(installed.isEmbeddingOnly);

    try {
      const inspected = await this.inspectModel(installed.name, installed.digest);
      toolSupport = inspected.toolSupport;
      chatCapable = inspected.chatCapable;
      isEmbeddingOnly = inspected.isEmbeddingOnly;
      this.lastCapability = toolSupport;
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Pre-chat capability check');
      console.error(classified.sanitizedLog);
      // If /api/show failed with non-fatal issue on an older server, proceed conservatively only if not offline/timeout
      if (classified.status === 'offline' || classified.status === 'temporarily_unavailable') {
        this.lastStatus = classified.status;
        throw new Error(classified.userMessage);
      }
      toolSupport = 'unknown';
    }

    if (isEmbeddingOnly || chatCapable === false) {
      this.lastStatus = 'error';
      throw new Error(
        `Ollama model "${installed.name}" is an embedding-only model and cannot be used for chat.`
      );
    }

    let includeTools = toolSupport !== 'unsupported';
    const buildBaseMessages = (toolsEnabled: boolean): OllamaChatMessagePayload[] => {
      let systemContent = buildSystemPrompt(character);
      if (!toolsEnabled) {
        systemContent +=
          '\n\nImportant Runtime Limitation: This local model does not support tool calling. ' +
          'You CANNOT create, update, delete, or snooze reminders, start or stop timers, or query live battery/system status directly. ' +
          'Never claim you performed those actions. Instead, tell the user honestly that tool actions are unavailable on this model and guide them to the Reminders or Timers tab.';
      }

      const mapped: OllamaChatMessagePayload[] = [{ role: 'system', content: systemContent }];
      const recent = messages.slice(-12);
      for (const msg of recent) {
        if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'system') {
          continue;
        }
        mapped.push({
          role: msg.role,
          content: msg.content,
        });
      }
      return mapped;
    };

    const requestMessages = buildBaseMessages(includeTools);
    const ollamaTools = this.toolRegistry.getOllamaToolDeclarations();

    const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    const toolResults: Array<{ callId: string; name: string; result: unknown }> = [];
    const executedCallIds = new Set<string>();

    let round = 0;
    let reachedMaxToolRounds = false;
    let retriedWithoutTools = false;

    try {
      while (true) {
        let response: OllamaChatResponse;
        try {
          response = await this.requestJson<OllamaChatResponse>(
            '/api/chat',
            {
              method: 'POST',
              body: {
                model: installed.name,
                messages: requestMessages,
                stream: false,
                ...(includeTools ? { tools: ollamaTools } : {}),
              },
            },
            OLLAMA_CHAT_TIMEOUT_MS
          );
        } catch (chatErr: unknown) {
          if (includeTools && !retriedWithoutTools && isToolUnsupportedHttpError(chatErr)) {
            // Model rejected tools on /api/chat: cache capability as unsupported and retry once without tools
            retriedWithoutTools = true;
            includeTools = false;
            toolSupport = 'unsupported';
            this.lastCapability = 'unsupported';
            this.capabilityCache.set(installed.name, {
              digest: installed.digest,
              toolSupport: 'unsupported',
              chatCapable: true,
              isEmbeddingOnly: false,
            });
            requestMessages.splice(0, requestMessages.length, ...buildBaseMessages(false));
            continue;
          }
          throw chatErr;
        }

        if (!response || typeof response !== 'object') {
          throw new OllamaMalformedResponseError('Expected JSON object from /api/chat.');
        }
        if (typeof response.error === 'string' && response.error.trim()) {
          throw new OllamaHttpError(500, response.error.trim());
        }
        if (!response.message || typeof response.message !== 'object') {
          throw new OllamaMalformedResponseError('Missing message object in /api/chat response.');
        }

        const rawContent =
          typeof response.message.content === 'string' ? response.message.content : '';
        const rawToolCalls = Array.isArray(response.message.tool_calls)
          ? (response.message.tool_calls as OllamaToolCallRaw[])
          : [];

        if (!includeTools || rawToolCalls.length === 0) {
          let finalText = rawContent.trim();

          if (!finalText) {
            if (toolResults.length > 0) {
              const okTools = toolResults.filter((tr) => !(tr.result as any)?.error);
              const errTools = toolResults.filter((tr) => Boolean((tr.result as any)?.error));
              if (okTools.length > 0 && errTools.length === 0) {
                finalText = `I completed the requested action (${okTools.map((t) => t.name).join(', ')}), but the local model did not provide a follow-up message.`;
              } else if (okTools.length > 0 && errTools.length > 0) {
                finalText = `I completed ${okTools.map((t) => t.name).join(', ')}, while ${errTools.map((t) => t.name).join(', ')} failed.`;
              } else {
                finalText =
                  'I attempted the requested action, but the tool call failed and the local model did not provide a follow-up message.';
              }
            } else {
              finalText =
                'I received your message, but the local model returned an empty response. Please try again.';
            }
          }

          this.lastStatus = 'connected';
          return {
            content: finalText,
            toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
            toolResults: toolResults.length > 0 ? toolResults : undefined,
          };
        }

        if (round >= MAX_OLLAMA_TOOL_ROUNDS) {
          reachedMaxToolRounds = true;
          break;
        }

        round += 1;

        // Preserve assistant tool-call message in the in-memory Ollama request history
        requestMessages.push({
          role: 'assistant',
          content: rawContent,
          tool_calls: rawToolCalls,
        });

        for (let idx = 0; idx < rawToolCalls.length; idx++) {
          const tc = rawToolCalls[idx];
          const explicitId = typeof tc?.id === 'string' && tc.id.trim() ? tc.id.trim() : '';
          if (explicitId && executedCallIds.has(explicitId)) {
            continue;
          }
          const callId = explicitId || `ollama_r${round}_${idx}`;
          executedCallIds.add(callId);

          const name = typeof tc?.function?.name === 'string' ? tc.function.name.trim() : '';
          if (!name) {
            const invalidError = 'Invalid tool call: missing tool name.';
            toolResults.push({ callId, name: 'unknown_tool', result: { error: invalidError } });
            requestMessages.push({
              role: 'tool',
              tool_name: 'unknown_tool',
              content: JSON.stringify({ error: invalidError }),
            });
            continue;
          }

          let parsedArgs: Record<string, unknown> = {};
          const rawArgs = tc?.function?.arguments;
          let argsError: string | null = null;

          if (rawArgs === undefined || rawArgs === null) {
            parsedArgs = {};
          } else if (typeof rawArgs === 'string') {
            try {
              const decoded = JSON.parse(rawArgs);
              if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
                parsedArgs = decoded as Record<string, unknown>;
              } else {
                argsError = `Invalid arguments for '${name}': expected a JSON object.`;
              }
            } catch {
              argsError = `Invalid JSON arguments for '${name}'.`;
            }
          } else if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
            parsedArgs = rawArgs as Record<string, unknown>;
          } else {
            argsError = `Invalid arguments for '${name}': expected an object.`;
          }

          toolCalls.push({ id: callId, name, args: parsedArgs });

          onToolActivity?.({
            toolName: name,
            status: 'running',
            label: `Executing ${name}...`,
          });

          let resultPayload: unknown;
          if (argsError) {
            onToolActivity?.({
              toolName: name,
              status: 'error',
              label: `Failed: ${argsError}`,
            });
            resultPayload = { error: argsError };
          } else {
            const execution = await this.toolRegistry.execute(name, parsedArgs, this.toolContext);
            if (execution.success) {
              onToolActivity?.({
                toolName: name,
                status: 'completed',
                label: `Completed ${name}`,
              });
              resultPayload = execution.result;
            } else {
              onToolActivity?.({
                toolName: name,
                status: 'error',
                label: `Failed: ${execution.error}`,
              });
              resultPayload = { error: execution.error };
            }
          }

          toolResults.push({ callId, name, result: resultPayload });
          requestMessages.push({
            role: 'tool',
            tool_name: name,
            content: JSON.stringify(resultPayload),
          });
        }
      }

      if (reachedMaxToolRounds) {
        const executedSummary =
          toolResults.length > 0
            ? ` (${Array.from(new Set(toolResults.map((tr) => tr.name))).join(', ')})`
            : '';
        this.lastStatus = 'connected';
        return {
          content: `I completed the executed actions${executedSummary}, but stopped because the request exceeded the maximum number of tool-calling steps (${MAX_OLLAMA_TOOL_ROUNDS}).`,
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          toolResults: toolResults.length > 0 ? toolResults : undefined,
        };
      }

      throw new OllamaMalformedResponseError('Ollama chat loop terminated unexpectedly.');
    } catch (err: unknown) {
      const classified = classifyOllamaError(err, '[OllamaProvider] Chat');
      console.error(classified.sanitizedLog);
      if (classified.status === 'offline') {
        this.lastServerReachable = false;
      }
      this.lastStatus = classified.status;
      throw new Error(classified.userMessage);
    }
  }
}
