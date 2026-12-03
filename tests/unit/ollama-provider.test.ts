import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  OllamaProvider,
  OLLAMA_DEFAULT_BASE_URL,
  MAX_OLLAMA_TOOL_ROUNDS,
  validateLoopbackBaseUrl,
} from '../../src/main/services/ai/providers/ollama-provider';
import { ToolRegistry, ToolContext } from '../../src/main/services/ai/tools/registry';
import { registerDefaultTools } from '../../src/main/services/ai/tools/implementations';
import { AIMessage, ToolActivity } from '@shared/types/ai';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMessage(
  role: 'user' | 'assistant' | 'system',
  content: string,
  id = 'msg-1'
): AIMessage {
  return {
    id,
    conversationId: 'default-conversation',
    role,
    content,
    createdAt: Date.now(),
  };
}

describe('OllamaProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let registry: ToolRegistry;
  let mockToolContext: ToolContext;
  let selectedModel: string;
  let provider: OllamaProvider;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    registry = new ToolRegistry();
    registerDefaultTools(registry);

    mockToolContext = {
      reminderEngine: {
        create: vi.fn((input: any) => ({
          id: 'rem-1',
          ...input,
          next_run_at: Date.now() + 1800_000,
        })),
        list: vi.fn(() => [{ id: 'rem-1', title: 'Stretch', enabled: true, schedule_type: 'interval', schedule_data: { intervalMinutes: 30 }, next_run_at: Date.now() + 600_000 }]),
        update: vi.fn((id: string, input: any) => ({ id, ...input })),
        delete: vi.fn(),
        snooze: vi.fn(),
      } as any,
      timerEngine: {
        createTimer: vi.fn((input: any) => ({ id: 't-1', ...input })),
        startTimer: vi.fn((id: string) => ({ id, label: 'Focus', ends_at: Date.now() + 600_000 })),
        pauseTimer: vi.fn(),
        cancelTimer: vi.fn(),
        getActiveTimer: vi.fn(() => null),
        getPomodoroState: vi.fn(() => ({ activeTimer: null, phase: 'focus', completedCycles: 0 })),
      } as any,
      systemService: {
        getBatteryStatus: vi.fn().mockResolvedValue({ percent: 80, isOnBattery: false, isCharging: true }),
      } as any,
      settingsStore: {
        get: vi.fn(() => 'idle'),
      } as any,
      characterRegistry: {
        getActive: vi.fn(() => ({ name: 'Roa Cat', personality: { cheerful: 0.9 } })),
      } as any,
    };

    selectedModel = 'qwen3:8b';
    provider = new OllamaProvider(registry, mockToolContext, () => selectedModel);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('base URL security boundary', () => {
    it('defaults to http://localhost:11434 and rejects non-loopback or credentialed URLs', () => {
      expect(provider.getBaseUrl()).toBe(OLLAMA_DEFAULT_BASE_URL);
      expect(validateLoopbackBaseUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434');
      expect(() => validateLoopbackBaseUrl('https://ollama.example.com')).toThrow();
      expect(() => validateLoopbackBaseUrl('http://192.168.1.50:11434')).toThrow();
      expect(() => validateLoopbackBaseUrl('http://user:pass@localhost:11434')).toThrow();
    });
  });

  describe('connection detection and model discovery', () => {
    it('detects reachable Ollama version, installed models, and tool capability', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ version: '0.12.0' }))
        .mockResolvedValueOnce(
          jsonResponse({
            models: [
              {
                name: 'qwen3:8b',
                model: 'qwen3:8b',
                size: 4919142412,
                modified_at: '2026-10-01T12:00:00Z',
                digest: 'sha256:abc123',
                details: {
                  family: 'qwen3',
                  families: ['qwen3'],
                  parameter_size: '8.0B',
                  quantization_level: 'Q4_K_M',
                },
              },
            ],
          })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            capabilities: ['completion', 'tools'],
          })
        );

      const res = await provider.testConnection();
      expect(res).toEqual({ success: true });
      expect(await provider.getStatus()).toBe('connected');
      expect(provider.getLastServerReachable()).toBe(true);
      expect(provider.getLastModelCount()).toBe(1);
      expect(provider.getLastCapability()).toBe('supported');
    });

    it('reports offline when Ollama connection is refused', async () => {
      const connErr = Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNREFUSED' },
      });
      fetchMock.mockRejectedValueOnce(connErr);

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('offline');
      expect(res.error).toContain('Ollama is not running');
      expect(await provider.getStatus()).toBe('offline');
      expect(provider.getLastServerReachable()).toBe(false);
    });

    it('reports temporarily_unavailable on connection timeout', async () => {
      const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
      fetchMock.mockRejectedValueOnce(abortErr);

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('temporarily_unavailable');
      expect(res.error).toContain('timed out');
      expect(await provider.getStatus()).toBe('temporarily_unavailable');
    });

    it('classifies HTTP 500 server errors on /api/version', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'internal error' }, 500));

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('temporarily_unavailable');
      expect(res.error).toContain('HTTP 500');
    });

    it('reports not_configured when server is reachable but 0 models are installed', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ version: '0.12.0' }))
        .mockResolvedValueOnce(jsonResponse({ models: [] }));

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('not_configured');
      expect(res.error).toContain('no local models are installed');
      expect(provider.getLastServerReachable()).toBe(true);
      expect(provider.getLastModelCount()).toBe(0);
    });

    it('handles malformed /api/tags payloads cleanly', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ version: '0.12.0' }))
        .mockResolvedValueOnce(jsonResponse({ invalid: true }));

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('error');
      expect(res.error).toContain('unexpected response');
    });

    it('normalizes model metadata including missing optional fields', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          models: [
            {
              name: 'llama3.2:latest',
              model: 'llama3.2:latest',
              size: 2000000,
              modified_at: '2026-10-01T00:00:00Z',
              digest: 'sha256:def',
              details: {
                family: 'llama',
                parameter_size: '3.2B',
                quantization_level: 'Q4_K_M',
              },
            },
            {
              name: 'custom-tag:v1',
            },
          ],
        })
      );

      const models = await provider.listModels();
      expect(models).toHaveLength(2);
      expect(models[0]).toEqual({
        name: 'llama3.2:latest',
        model: 'llama3.2:latest',
        size: 2000000,
        modifiedAt: '2026-10-01T00:00:00Z',
        digest: 'sha256:def',
        family: 'llama',
        families: undefined,
        parameterSize: '3.2B',
        quantizationLevel: 'Q4_K_M',
        toolSupport: 'unknown',
        chatCapable: 'unknown',
        isEmbeddingOnly: false,
      });
      expect(models[1].name).toBe('custom-tag:v1');
      expect(models[1].model).toBe('custom-tag:v1');
    });

    it('detects when selected model is missing from installed list without substituting', async () => {
      selectedModel = 'removed-model:latest';
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ version: '0.12.0' }))
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b' }] }));

      const inspection = await provider.inspectRuntime();
      expect(inspection.reachable).toBe(true);
      expect(inspection.selectedModel).toBe('removed-model:latest');
      expect(inspection.selectedModelInstalled).toBe(false);
      expect(inspection.errorCode).toBe('error');
      expect(inspection.error).toContain('not installed');
    });

    it('inspects tool-capable, non-tool-capable, unknown-capability, and embedding-only models and caches /api/show', async () => {
      // 1. Tool-capable
      fetchMock.mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }));
      const capSupported = await provider.inspectModel('qwen3:8b', 'digest-1');
      expect(capSupported).toEqual({
        toolSupport: 'supported',
        chatCapable: true,
        isEmbeddingOnly: false,
      });
      // Cached second call should not hit fetch
      const capCached = await provider.inspectModel('qwen3:8b', 'digest-1');
      expect(capCached).toEqual(capSupported);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // 2. Non-tool-capable chat model
      fetchMock.mockResolvedValueOnce(jsonResponse({ capabilities: ['completion'] }));
      const capUnsupported = await provider.inspectModel('gemma2:2b', 'digest-2');
      expect(capUnsupported).toEqual({
        toolSupport: 'unsupported',
        chatCapable: true,
        isEmbeddingOnly: false,
      });

      // 3. Older Ollama server omitting capabilities
      fetchMock.mockResolvedValueOnce(jsonResponse({ details: { family: 'llama' } }));
      const capUnknown = await provider.inspectModel('llama3:8b', 'digest-3');
      expect(capUnknown).toEqual({
        toolSupport: 'unknown',
        chatCapable: 'unknown',
        isEmbeddingOnly: false,
      });

      // 4. Embedding-only model
      fetchMock.mockResolvedValueOnce(jsonResponse({ capabilities: ['embedding'] }));
      const capEmbed = await provider.inspectModel('nomic-embed-text:latest', 'digest-4');
      expect(capEmbed).toEqual({
        toolSupport: 'unsupported',
        chatCapable: false,
        isEmbeddingOnly: true,
      });
    });

    it('rejects embedding-only models during testConnection', async () => {
      selectedModel = 'nomic-embed-text:latest';
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ version: '0.12.0' }))
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'nomic-embed-text:latest' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['embedding'] }));

      const res = await provider.testConnection();
      expect(res.success).toBe(false);
      expect(res.code).toBe('error');
      expect(res.error).toContain('embedding-only');
    });
  });

  describe('chat', () => {
    it('sends system, user, and assistant history with stream: false and returns assistant text', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }))
        .mockResolvedValueOnce(
          jsonResponse({
            model: 'qwen3:8b',
            message: { role: 'assistant', content: 'Hello from local Ollama!' },
            done: true,
          })
        );

      const history: AIMessage[] = [
        makeMessage('user', 'Hi Roa', 'm1'),
        makeMessage('assistant', 'Meow! How can I help?', 'm2'),
        makeMessage('user', 'How are you?', 'm3'),
      ];

      const res = await provider.chat(history, { name: 'Roa Cat', personality: { cheerful: 0.9 } } as any);
      expect(res.content).toBe('Hello from local Ollama!');
      expect(await provider.getStatus()).toBe('connected');

      const chatCall = fetchMock.mock.calls[2];
      expect(chatCall[0]).toBe('http://localhost:11434/api/chat');
      const sentBody = JSON.parse(chatCall[1].body);
      expect(sentBody.model).toBe('qwen3:8b');
      expect(sentBody.stream).toBe(false);
      expect(sentBody.messages[0].role).toBe('system');
      expect(sentBody.messages.slice(1)).toEqual([
        { role: 'user', content: 'Hi Roa' },
        { role: 'assistant', content: 'Meow! How can I help?' },
        { role: 'user', content: 'How are you?' },
      ]);
      expect(sentBody.tools).toHaveLength(10);
    });

    it('throws clear error when no model is selected', async () => {
      selectedModel = '';
      await expect(provider.chat([makeMessage('user', 'Hi')], null)).rejects.toThrow(
        'No Ollama model is selected'
      );
      expect(await provider.getStatus()).toBe('not_configured');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('throws clear error when selected model is missing from /api/tags', async () => {
      selectedModel = 'missing:latest';
      fetchMock.mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b' }] }));

      await expect(provider.chat([makeMessage('user', 'Hi')], null)).rejects.toThrow(
        'is not installed'
      );
      expect(await provider.getStatus()).toBe('error');
    });

    it('handles HTTP 404 model-not-found from /api/chat', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }))
        .mockResolvedValueOnce(jsonResponse({ error: "model 'qwen3:8b' not found" }, 404));

      await expect(provider.chat([makeMessage('user', 'Hi')], null)).rejects.toThrow('not found');
      expect(await provider.getStatus()).toBe('error');
    });

    it('handles request timeouts, malformed responses, and empty responses safely', async () => {
      // Timeout
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }))
        .mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));

      await expect(provider.chat([makeMessage('user', 'Hi')], null)).rejects.toThrow('timed out');
      expect(await provider.getStatus()).toBe('temporarily_unavailable');

      // Malformed response
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ message: null }));

      await expect(provider.chat([makeMessage('user', 'Hi')], null)).rejects.toThrow(
        'unexpected response format'
      );

      // Empty response
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ message: { role: 'assistant', content: '   ' }, done: true }));

      const emptyRes = await provider.chat([makeMessage('user', 'Hi')], null);
      expect(emptyRes.content).toContain('empty response');
    });
  });

  describe('tool execution', () => {
    it('executes multiple tool calls sequentially in one response and preserves tool history', async () => {
      const activities: ToolActivity[] = [];
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }))
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  function: {
                    name: 'create_reminder',
                    arguments: {
                      title: 'Drink water',
                      schedule_type: 'interval',
                      schedule_data: '30m',
                    },
                  },
                },
                {
                  function: {
                    name: 'get_current_time',
                    arguments: {},
                  },
                },
              ],
            },
            done: true,
          })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: 'Reminder set for every 30 minutes!',
            },
            done: true,
          })
        );

      const res = await provider.chat(
        [makeMessage('user', 'Remind me to drink water every 30m and tell me the time')],
        null,
        (a) => activities.push(a)
      );

      expect(res.content).toBe('Reminder set for every 30 minutes!');
      expect(res.toolCalls).toHaveLength(2);
      expect(res.toolResults).toHaveLength(2);
      expect(activities.map((a) => `${a.toolName}:${a.status}`)).toEqual([
        'create_reminder:running',
        'create_reminder:completed',
        'get_current_time:running',
        'get_current_time:completed',
      ]);

      // Verify continuation payload includes assistant tool_calls + two role: 'tool' messages with tool_name
      const followUpBody = JSON.parse(fetchMock.mock.calls[3][1].body);
      const tail = followUpBody.messages.slice(-3);
      expect(tail[0].role).toBe('assistant');
      expect(tail[0].tool_calls).toHaveLength(2);
      expect(tail[1].role).toBe('tool');
      expect(tail[1].tool_name).toBe('create_reminder');
      expect(tail[2].role).toBe('tool');
      expect(tail[2].tool_name).toBe('get_current_time');
    });

    it('supports sequential tool rounds and rejects unknown/invalid/failed tools safely', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion', 'tools'] }))
        // Round 1: unknown tool + invalid args
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c1', function: { name: 'exec_shell', arguments: { cmd: 'whoami' } } },
                { id: 'c2', function: { name: 'create_reminder', arguments: { title: '' } } },
              ],
            },
          })
        )
        // Round 2: valid tool call after error recovery
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c3', function: { name: 'list_reminders', arguments: {} } },
              ],
            },
          })
        )
        // Round 3: final response
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: 'I could not run that command, but I listed your reminders.',
            },
          })
        );

      const res = await provider.chat([makeMessage('user', 'Check reminders')], null);

      expect(res.content).toBe('I could not run that command, but I listed your reminders.');
      expect(res.toolResults?.[0].result).toEqual({
        error: "Tool 'exec_shell' is not in the allowlist.",
      });
      expect((res.toolResults?.[1].result as any).error).toContain('validation failed');
      expect((res.toolResults?.[2].result as any).count).toBe(1);
    });

    it('deduplicates repeated explicit tool call IDs and enforces MAX_OLLAMA_TOOL_ROUNDS', async () => {
      let round = 0;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith('/api/tags')) {
          return jsonResponse({ models: [{ name: 'qwen3:8b', digest: 'd1' }] });
        }
        if (url.endsWith('/api/show')) {
          return jsonResponse({ capabilities: ['completion', 'tools'] });
        }
        round += 1;
        return jsonResponse({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: `loop-${round}`, function: { name: 'get_current_time', arguments: {} } },
              // Duplicate call ID in same response must be skipped
              { id: `loop-${round}`, function: { name: 'get_current_time', arguments: {} } },
            ],
          },
        });
      });

      const res = await provider.chat([makeMessage('user', 'Loop forever')], null);

      expect(res.toolCalls).toHaveLength(MAX_OLLAMA_TOOL_ROUNDS);
      expect(res.content).toContain(`maximum number of tool-calling steps (${MAX_OLLAMA_TOOL_ROUNDS})`);
    });
  });

  describe('models without tool-calling support', () => {
    it('omits tools and completes text chat when capabilities exclude tools', async () => {
      selectedModel = 'gemma2:2b';
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'gemma2:2b', digest: 'd2' }] }))
        .mockResolvedValueOnce(jsonResponse({ capabilities: ['completion'] }))
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: 'I cannot run tools directly, please use the Reminders tab!',
              // Even if a non-tool model emits stray tool_calls, it must never execute
              tool_calls: [{ function: { name: 'delete_reminder', arguments: { id: 'rem-1' } } }],
            },
            done: true,
          })
        );

      const res = await provider.chat([makeMessage('user', 'Delete my reminder')], null);

      expect(res.content).toContain('Reminders tab');
      expect(res.toolCalls).toBeUndefined();
      expect(mockToolContext.reminderEngine.delete).not.toHaveBeenCalled();

      const chatBody = JSON.parse(fetchMock.mock.calls[2][1].body);
      expect(chatBody.tools).toBeUndefined();
      expect(chatBody.messages[0].content).toContain('does not support tool calling');
    });

    it('falls back once without tools when unknown-capability model rejects tools with HTTP 400', async () => {
      selectedModel = 'legacy-model:latest';
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'legacy-model:latest', digest: 'd3' }] }))
        // Older Ollama server omits capabilities field -> 'unknown'
        .mockResolvedValueOnce(jsonResponse({ details: { family: 'llama' } }))
        // First /api/chat rejects tools
        .mockResolvedValueOnce(
          jsonResponse({ error: 'registry.ollama.ai/library/legacy-model:latest does not support tools' }, 400)
        )
        // Single retry without tools succeeds
        .mockResolvedValueOnce(
          jsonResponse({
            message: {
              role: 'assistant',
              content: 'Text chat works without tools.',
            },
            done: true,
          })
        );

      const res = await provider.chat([makeMessage('user', 'Hello')], null);
      expect(res.content).toBe('Text chat works without tools.');
      expect(provider.getLastCapability()).toBe('unsupported');

      const firstChatBody = JSON.parse(fetchMock.mock.calls[2][1].body);
      const retryChatBody = JSON.parse(fetchMock.mock.calls[3][1].body);
      expect(firstChatBody.tools).toBeDefined();
      expect(retryChatBody.tools).toBeUndefined();

      // Next turn skips tools immediately using cached 'unsupported' capability
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ models: [{ name: 'legacy-model:latest', digest: 'd3' }] }))
        .mockResolvedValueOnce(
          jsonResponse({ message: { role: 'assistant', content: 'Turn 2' }, done: true })
        );
      await provider.chat([makeMessage('user', 'Hello again')], null);
      const turn2Body = JSON.parse(fetchMock.mock.calls[5][1].body);
      expect(turn2Body.tools).toBeUndefined();
    });
  });

  it('sanitizes logs and never logs full prompt contents on failure', async () => {
    const privatePrompt = 'SUPER_SECRET_USER_DIARY_ENTRY_XYZ';
    fetchMock.mockRejectedValueOnce(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    );

    await expect(provider.chat([makeMessage('user', privatePrompt)], null)).rejects.toThrow(
      'Ollama is not running'
    );
    const logged = consoleErrorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(privatePrompt);
  });
});
