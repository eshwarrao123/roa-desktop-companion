import { GoogleGenAI } from '@google/genai';
import { AIProvider, AIChatResult } from './provider.interface';
import { AIProviderStatus, AIMessage, ToolActivity } from '@shared/types/ai';
import { CharacterManifest } from '@shared/types/pet';
import { CredentialStore } from '../credential-store';
import { ToolRegistry, ToolContext } from '../tools/registry';
import { buildSystemPrompt } from '../system-prompt';

/**
 * Internal Gemini model policy.
 * Gemini 4 Hydrogen is the sole supported Gemini model for ROA.
 */
export const GEMINI_DEFAULT_MODEL = 'gemini-4-hydrogen';

export const GEMINI_TEST_TIMEOUT_MS = 15_000;
export const GEMINI_CHAT_TIMEOUT_MS = 50_000;
export const GEMINI_CHAT_OVERALL_TIMEOUT_MS = 60_000;
export const GEMINI_CHAT_MAX_RETRIES = 2;
export const MAX_TOOL_ROUNDS = 6;

const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
  'EAI_AGAIN',
]);

const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

export function sanitizeError(errorStr: string, apiKey?: string): string {
  let sanitized = errorStr;
  if (apiKey && apiKey.trim().length > 4) {
    sanitized = sanitized.split(apiKey.trim()).join('[REDACTED_KEY]');
  }
  sanitized = sanitized.replace(/AIza[0-9A-Za-z-_]{20,}/g, '[REDACTED_KEY]');
  sanitized = sanitized.replace(
    /(x-goog-api-key["':\s=]+)[^\s"',;}]+/gi,
    '$1[REDACTED_KEY]'
  );
  sanitized = sanitized.replace(
    /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    '$1[REDACTED]'
  );
  return sanitized;
}

interface ClassifiedGeminiError {
  status: AIProviderStatus;
  sanitizedMessage: string;
  testError: string;
  chatError: string;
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

function classifyGeminiError(err: unknown, apiKey?: string): ClassifiedGeminiError {
  const anyErr = err as any;
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const sanitized = sanitizeError(rawMessage, apiKey);
  const errName = typeof anyErr?.name === 'string' ? anyErr.name : '';
  const httpStatus: number | undefined =
    anyErr?.status ??
    anyErr?.statusCode ??
    (anyErr?.response ? anyErr.response.status : undefined);
  const errCode = extractNestedErrorCode(err);

  // 1. Invalid credential / Unauthenticated (401)
  if (
    httpStatus === 401 ||
    errName === 'AuthenticationError' ||
    sanitized.includes('API_KEY_INVALID') ||
    sanitized.includes('API key not valid') ||
    sanitized.includes('UNAUTHENTICATED')
  ) {
    return {
      status: 'invalid_credential',
      sanitizedMessage: sanitized,
      testError: 'Invalid API key. Please check your key from Google AI Studio.',
      chatError: 'Your Gemini API key is no longer valid. Please update it in Settings.',
    };
  }

  // 2. Unauthorized / Permission denied (403)
  if (
    httpStatus === 403 ||
    errName === 'PermissionDeniedError' ||
    sanitized.includes('PERMISSION_DENIED') ||
    /\bunauthorized\b/i.test(sanitized)
  ) {
    return {
      status: 'invalid_credential',
      sanitizedMessage: sanitized,
      testError:
        'Unauthorized: This API key does not have permission to access the Gemini API or the service is not enabled.',
      chatError:
        'Your Gemini API key does not have permission to access Gemini 4 Hydrogen. Please check your key permissions in Google AI Studio.',
    };
  }

  // 3a. Daily quota exhausted (free tier limit reached)
  const isDailyQuota =
    (httpStatus === 429 &&
      (/\bper day\b/i.test(sanitized) ||
        /\bdaily\b/i.test(sanitized) ||
        sanitized.includes('Free Tier'))) ||
    /requests per day/i.test(sanitized);

  if (isDailyQuota) {
    return {
      status: 'daily_quota_exceeded',
      sanitizedMessage: sanitized,
      testError:
        "Gemini's free daily limit has been reached. Your API key is still valid. " +
        "You can continue using ROA's local features and try Gemini again after the quota resets.",
      chatError:
        "Gemini's free daily limit has been reached. Your API key is still valid. " +
        "You can continue using ROA's local features and try Gemini again after the quota resets.",
    };
  }

  // 3b. Transient rate limit (429)
  if (
    httpStatus === 429 ||
    errName === 'RateLimitError' ||
    sanitized.includes('RESOURCE_EXHAUSTED') ||
    /\bquota\b/i.test(sanitized) ||
    /\brate limit\b/i.test(sanitized)
  ) {
    return {
      status: 'rate_limited',
      sanitizedMessage: sanitized,
      testError: 'Request rate limit reached. Please wait a moment and try again.',
      chatError: 'Gemini is temporarily rate-limited. Please try again shortly.',
    };
  }

  // 4a. Request timeout
  if (
    errName === 'APIConnectionTimeoutError' ||
    errName === 'TimeoutError' ||
    (errCode && TIMEOUT_ERROR_CODES.has(errCode)) ||
    /\btimed out\b/i.test(sanitized) ||
    /\btimeout\b/i.test(sanitized)
  ) {
    return {
      status: 'temporarily_unavailable',
      sanitizedMessage: sanitized,
      testError: 'Connection timed out while reaching Gemini. Please try again in a moment.',
      chatError: 'Gemini took too long to respond. Please try again shortly.',
    };
  }

  // 4b. Network error / Offline
  if (
    errName === 'APIConnectionError' ||
    (errCode && NETWORK_ERROR_CODES.has(errCode)) ||
    sanitized.includes('fetch failed') ||
    sanitized.includes('NetworkError') ||
    sanitized.includes('getaddrinfo') ||
    sanitized.includes('Connection error') ||
    /\bnetwork\b/i.test(sanitized)
  ) {
    return {
      status: 'offline',
      sanitizedMessage: sanitized,
      testError:
        'Network error: Unable to reach Gemini API servers. Please check your internet connection.',
      chatError: "ROA can't reach Gemini right now. Check your internet connection.",
    };
  }

  // 5. Service temporarily unavailable (503 / 502 / 504 / high demand)
  if (
    httpStatus === 503 ||
    httpStatus === 502 ||
    httpStatus === 504 ||
    sanitized.includes('503') ||
    sanitized.includes('Service Unavailable') ||
    /\boverloaded\b/i.test(sanitized) ||
    /\bhigh demand\b/i.test(sanitized)
  ) {
    return {
      status: 'temporarily_unavailable',
      sanitizedMessage: sanitized,
      testError:
        'Gemini is temporarily unavailable due to high demand. Your key is valid — try again in a moment.',
      chatError: 'Gemini is temporarily unavailable. Please try again shortly.',
    };
  }

  // 6. Missing or unavailable resource (404)
  if (
    httpStatus === 404 ||
    errName === 'NotFoundError' ||
    sanitized.includes('NOT_FOUND') ||
    sanitized.includes('models/') ||
    /\bnot found\b/i.test(sanitized)
  ) {
    return {
      status: 'error',
      sanitizedMessage: sanitized,
      testError:
        'API configuration error: The Gemini 4 Hydrogen model or service endpoint was not found. Please verify your key at Google AI Studio.',
      chatError:
        'Gemini 4 Hydrogen could not be reached (404). Please verify your API key configuration in Settings.',
    };
  }

  // 7. Invalid request parameters (400)
  if (
    httpStatus === 400 ||
    errName === 'BadRequestError' ||
    sanitized.includes('INVALID_ARGUMENT')
  ) {
    return {
      status: 'error',
      sanitizedMessage: sanitized,
      testError: 'API configuration error: Invalid request parameters.',
      chatError:
        'Gemini rejected the request parameters. Please try rephrasing or clearing the conversation.',
    };
  }

  // 8. Unknown / unexpected error — do not expose raw SDK internals to renderer
  return {
    status: 'error',
    sanitizedMessage: sanitized,
    testError: 'Gemini API error: Unable to verify connection. Please try again.',
    chatError: 'An unexpected error occurred while reaching Gemini. Please try again.',
  };
}

interface PendingFunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

function extractPendingFunctionCalls(
  steps: Array<Record<string, any>> | undefined,
  executedCallIds: Set<string>,
  roundIndex: number
): PendingFunctionCall[] {
  if (!Array.isArray(steps) || steps.length === 0) {
    return [];
  }

  const completedResultCallIds = new Set<string>();
  let startIndex = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step?.type === 'function_result' && typeof step.call_id === 'string') {
      completedResultCallIds.add(step.call_id);
      startIndex = i + 1;
    } else if (step?.type === 'user_input') {
      startIndex = i + 1;
    }
  }

  const pending: PendingFunctionCall[] = [];
  for (let i = startIndex; i < steps.length; i++) {
    const step = steps[i];
    if (step?.type !== 'function_call') {
      continue;
    }

    const callId =
      typeof step.id === 'string' && step.id.trim()
        ? step.id.trim()
        : `call_r${roundIndex}_${pending.length}`;

    if (executedCallIds.has(callId) || completedResultCallIds.has(callId)) {
      continue;
    }

    const name = typeof step.name === 'string' ? step.name.trim() : '';
    const args =
      step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
        ? (step.arguments as Record<string, unknown>)
        : {};

    pending.push({ id: callId, name, args });
  }

  return pending;
}

export class GeminiProvider implements AIProvider {
  public readonly id = 'gemini';
  private credentialStore: CredentialStore;
  private toolRegistry: ToolRegistry;
  private toolContext: ToolContext;
  private readonly model: string = GEMINI_DEFAULT_MODEL;
  private lastStatus: AIProviderStatus = 'not_configured';

  constructor(
    credentialStore: CredentialStore,
    toolRegistry: ToolRegistry,
    toolContext: ToolContext,
    model: string = GEMINI_DEFAULT_MODEL
  ) {
    this.credentialStore = credentialStore;
    this.toolRegistry = toolRegistry;
    this.toolContext = toolContext;
    if (model !== GEMINI_DEFAULT_MODEL) {
      console.warn(
        `[GeminiProvider] Ignoring non-Hydrogen model "${model}"; enforcing "${GEMINI_DEFAULT_MODEL}".`
      );
    }
    this.model = GEMINI_DEFAULT_MODEL;
  }

  public getModel(): string {
    return this.model;
  }

  public async isConfigured(): Promise<boolean> {
    return this.credentialStore.hasApiKey();
  }

  /**
   * Wraps a promise with a timeout to prevent indefinite hanging.
   * Throws an error if the promise doesn't resolve within the specified time.
   * Properly cleans up the timeout handle when the promise settles.
   */
  private withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
    let timeoutHandle: NodeJS.Timeout | null = null;

    const timeoutPromise = new Promise<T>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(timeoutMessage));
      }, timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    });
  }

  public async testConnection(apiKey?: string): Promise<{
    success: boolean;
    error?: string;
    code?: AIProviderStatus;
  }> {
    const key = apiKey || (await this.credentialStore.getApiKey());
    if (!key || !key.trim()) {
      this.lastStatus = 'not_configured';
      return {
        success: false,
        error: 'No API key provided.',
        code: 'not_configured',
      };
    }

    try {
      const client = new GoogleGenAI({ apiKey: key.trim() });
      await client.interactions.create(
        {
          model: this.model,
          input: 'Test connection. Respond with OK.',
          generation_config: {
            thinking_level: 'low',
          },
        },
        {
          timeout: GEMINI_TEST_TIMEOUT_MS,
          maxRetries: 0,
        }
      );

      this.lastStatus = 'connected';
      return { success: true };
    } catch (err: unknown) {
      const classified = classifyGeminiError(err, key);
      console.error('[GeminiProvider] Connection test error:', classified.sanitizedMessage);
      this.lastStatus = classified.status;
      return {
        success: false,
        error: classified.testError,
        code: classified.status,
      };
    }
  }

  public async chat(
    messages: AIMessage[],
    character: CharacterManifest | null,
    onToolActivity?: (activity: ToolActivity) => void
  ): Promise<AIChatResult> {
    const apiKey = await this.credentialStore.getApiKey();
    if (!apiKey || !apiKey.trim()) {
      throw new Error('Gemini API key is not configured.');
    }

    const trimmedKey = apiKey.trim();
    const client = new GoogleGenAI({ apiKey: trimmedKey });
    const systemInstruction = buildSystemPrompt(character);
    const tools = this.toolRegistry.getFunctionDeclarations();

    // Format recent conversation context for the model input
    const recentMessages = messages.slice(-8);
    const conversationContext = recentMessages
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n\n');

    const prompt = `${conversationContext}\n\nAssistant:`;

    const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    const toolResults: Array<{ callId: string; name: string; result: unknown }> = [];
    const executedCallIds = new Set<string>();

    try {
      let currentInteraction = await this.withTimeout(
        client.interactions.create(
          {
            model: this.model,
            system_instruction: systemInstruction,
            input: prompt,
            tools,
          },
          {
            timeout: GEMINI_CHAT_TIMEOUT_MS,
            maxRetries: GEMINI_CHAT_MAX_RETRIES,
          }
        ),
        GEMINI_CHAT_OVERALL_TIMEOUT_MS,
        'Initial Gemini API request timed out'
      );

      let round = 0;
      let reachedMaxToolRounds = false;

      while (true) {
        if (currentInteraction.status === 'failed' || (currentInteraction.errors && currentInteraction.errors.length > 0)) {
          const interactionErrMsg = currentInteraction.errors?.[0]?.message || 'Gemini interaction failed.';
          throw new Error(interactionErrMsg);
        }

        const pendingCalls = extractPendingFunctionCalls(
          currentInteraction.steps as Array<Record<string, any>> | undefined,
          executedCallIds,
          round + 1
        );

        if (pendingCalls.length === 0) {
          break;
        }

        if (round >= MAX_TOOL_ROUNDS) {
          reachedMaxToolRounds = true;
          break;
        }

        round += 1;
        const functionResultSteps: Array<{
          type: 'function_result';
          call_id: string;
          name?: string;
          is_error?: boolean;
          result: Array<{ type: 'text'; text: string }>;
        }> = [];

        for (const call of pendingCalls) {
          executedCallIds.add(call.id);

          if (!call.name) {
            const invalidError = 'Invalid tool call: missing tool name.';
            toolResults.push({
              callId: call.id,
              name: 'unknown_tool',
              result: { error: invalidError },
            });
            functionResultSteps.push({
              type: 'function_result',
              call_id: call.id,
              name: 'unknown_tool',
              is_error: true,
              result: [{ type: 'text', text: JSON.stringify({ error: invalidError }) }],
            });
            continue;
          }

          toolCalls.push({ id: call.id, name: call.name, args: call.args });

          onToolActivity?.({
            toolName: call.name,
            status: 'running',
            label: `Executing ${call.name}...`,
          });

          // Execute tool through allowlisted registry
          const execution = await this.toolRegistry.execute(call.name, call.args, this.toolContext);

          if (execution.success) {
            onToolActivity?.({
              toolName: call.name,
              status: 'completed',
              label: `Completed ${call.name}`,
            });
          } else {
            onToolActivity?.({
              toolName: call.name,
              status: 'error',
              label: `Failed: ${execution.error}`,
            });
          }

          const resultPayload = execution.success ? execution.result : { error: execution.error };
          toolResults.push({ callId: call.id, name: call.name, result: resultPayload });

          functionResultSteps.push({
            type: 'function_result',
            call_id: call.id,
            name: call.name,
            is_error: !execution.success,
            result: [{ type: 'text', text: JSON.stringify(resultPayload) }],
          });
        }

        if (!currentInteraction.id) {
          throw new Error('Incomplete Gemini interaction: missing interaction ID for tool continuation.');
        }

        // Submit all function results from this round together, chained via previous_interaction_id
        currentInteraction = await this.withTimeout(
          client.interactions.create(
            {
              model: this.model,
              input: functionResultSteps,
              tools,
              previous_interaction_id: currentInteraction.id,
            },
            {
              timeout: GEMINI_CHAT_TIMEOUT_MS,
              maxRetries: GEMINI_CHAT_MAX_RETRIES,
            }
          ),
          GEMINI_CHAT_OVERALL_TIMEOUT_MS,
          'Tool result submission timed out'
        );
      }

      // Extract final text response
      let finalText =
        typeof currentInteraction.output_text === 'string'
          ? currentInteraction.output_text.trim()
          : '';

      if (reachedMaxToolRounds) {
        const executedSummary =
          toolResults.length > 0
            ? ` (${Array.from(new Set(toolResults.map((tr) => tr.name))).join(', ')})`
            : '';
        if (!finalText) {
          finalText = `I completed the executed actions${executedSummary}, but stopped because the request exceeded the maximum number of tool-calling steps (${MAX_TOOL_ROUNDS}).`;
        }
      } else if (!finalText) {
        const status = currentInteraction.status;
        const isIncompleteStatus =
          status === 'requires_action' ||
          status === 'in_progress' ||
          status === 'incomplete' ||
          status === 'cancelled' ||
          status === 'budget_exceeded' ||
          status === 'queued';

        if (toolResults.length > 0) {
          const successfulTools = toolResults.filter((tr) => {
            const result = tr.result as any;
            return !result?.error;
          });
          const failedTools = toolResults.filter((tr) => {
            const result = tr.result as any;
            return Boolean(result?.error);
          });

          if (successfulTools.length > 0 && failedTools.length === 0) {
            const toolNames = successfulTools.map((tr) => tr.name).join(', ');
            finalText = `I completed the requested action (${toolNames}), but Gemini did not provide a follow-up message.`;
          } else if (successfulTools.length > 0 && failedTools.length > 0) {
            const okNames = successfulTools.map((tr) => tr.name).join(', ');
            const errNames = failedTools.map((tr) => tr.name).join(', ');
            finalText = `I completed ${okNames}, while ${errNames} failed, and Gemini did not provide a follow-up message.`;
          } else {
            finalText =
              'I attempted the requested action, but the tool call failed and Gemini did not provide a follow-up message.';
          }
        } else if (isIncompleteStatus) {
          finalText = `Gemini stopped before completing the response (status: ${status}). Please try again.`;
        } else {
          finalText =
            'I received your message, but the model returned an empty response. Please try again.';
        }
      }

      // Successful chat — service is available
      this.lastStatus = 'connected';

      return {
        content: finalText,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        toolResults: toolResults.length > 0 ? toolResults : undefined,
      };
    } catch (err: unknown) {
      const classified = classifyGeminiError(err, trimmedKey);
      console.error('[GeminiProvider] Chat error:', classified.sanitizedMessage);
      this.lastStatus = classified.status;
      throw new Error(classified.chatError);
    }
  }

  public async getStatus(): Promise<AIProviderStatus> {
    if (!(await this.isConfigured())) {
      return 'not_configured';
    }
    // Return the actual last known status.
    // Do not default to 'connected' merely because a key exists.
    // Status is only updated after actual API interactions (testConnection or chat).
    return this.lastStatus;
  }
}
