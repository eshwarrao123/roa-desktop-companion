import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { AIService } from '../../src/main/services/ai/ai-service';
import { SettingsStore } from '../../src/main/services/settings-store';
import { CharacterRegistry } from '../../src/main/services/character-registry';
import { CredentialStore } from '../../src/main/services/ai/credential-store';
import { WindowManager } from '../../src/main/window-manager';
import { GEMINI_DEFAULT_MODEL } from '../../src/main/services/ai/providers/gemini-provider';

const mockInteractionsCreate = vi.fn();

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    public interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

describe('AIService', () => {
  let settingsDb: Map<string, any>;
  let messagesDb: any[];
  let metadataDb: Map<string, any>;
  let mockDb: Database.Database;

  let settingsStore: SettingsStore;
  let characterRegistry: CharacterRegistry;
  let credentialStore: CredentialStore;
  let windowManager: WindowManager;
  let dashboardSendSpy: ReturnType<typeof vi.fn>;
  let petSendSpy: ReturnType<typeof vi.fn>;
  let aiService: AIService;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  function buildMockDb(): Database.Database {
    return {
      prepare: (sql: string) => {
        if (sql.includes('SELECT key, value_json FROM settings')) {
          return { all: () => Array.from(settingsDb.values()) };
        }
        if (sql.includes('INSERT INTO settings')) {
          return {
            run: (key: string, value_json: string, updated_at: number) => {
              settingsDb.set(key, { key, value_json, updated_at });
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('SELECT id FROM ai_conversations')) {
          return { get: () => ({ id: 'default-conversation' }) };
        }
        if (sql.includes('INSERT INTO ai_conversations')) {
          return { run: () => ({ changes: 1 }) };
        }
        if (sql.includes('SELECT id, conversation_id, role, content')) {
          return {
            all: () => messagesDb,
          };
        }
        if (sql.includes('INSERT INTO ai_messages')) {
          return {
            run: (...args: any[]) => {
              if (sql.includes("'user'")) {
                const [id, convId, content, created] = args;
                messagesDb.push({
                  id,
                  conversation_id: convId,
                  role: 'user',
                  content,
                  tool_calls_json: null,
                  tool_results_json: null,
                  created_at: created,
                });
              } else {
                const [id, convId, content, tc, tr, created] = args;
                messagesDb.push({
                  id,
                  conversation_id: convId,
                  role: 'assistant',
                  content,
                  tool_calls_json: tc,
                  tool_results_json: tr,
                  created_at: created,
                });
              }
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('DELETE FROM ai_messages')) {
          return {
            run: () => {
              messagesDb = [];
              return { changes: 1 };
            },
          };
        }
    if (sql.includes('SELECT last_tested_at, last_error_category FROM ai_provider_metadata')) {
      return {
        get: (providerId: string) => metadataDb.get(providerId),
      };
    }
    if (sql.includes('INSERT INTO ai_provider_metadata')) {
      return {
        run: (...args: any[]) => {
          if (sql.includes("'ollama'")) {
            const [isConf, model, baseUrl, tested, err, upd] = args;
            metadataDb.set('ollama', {
              provider_id: 'ollama',
              is_configured: isConf,
              model,
              base_url: baseUrl,
              last_tested_at: tested,
              last_error_category: err,
              updated_at: upd,
            });
          } else {
            const [isConf, model, tested, err, upd] = args;
            metadataDb.set('gemini', {
              provider_id: 'gemini',
              is_configured: isConf,
              model,
              last_tested_at: tested,
              last_error_category: err,
              updated_at: upd,
            });
          }
          return { changes: 1 };
        },
      };
    }
        if (sql.includes('UPDATE ai_provider_metadata')) {
          return {
            run: () => {
              const existing = metadataDb.get('gemini');
              if (existing) {
                existing.is_configured = 0;
                existing.last_error_category = null;
              }
              return { changes: 1 };
            },
          };
        }
        return {
          run: () => ({ changes: 1 }),
          get: () => undefined,
          all: () => [],
        };
      },
    } as unknown as Database.Database;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    settingsDb = new Map();
    messagesDb = [];
    metadataDb = new Map();
    mockDb = buildMockDb();

    settingsStore = new SettingsStore(mockDb);
    characterRegistry = {
      getActive: () => ({ name: 'ROA Cat', personality: { playful: 0.9 } }),
    } as unknown as CharacterRegistry;

    let savedKey: string | null = null;
    credentialStore = {
      hasApiKey: vi.fn(async () => Boolean(savedKey)),
      getApiKey: vi.fn(async () => savedKey),
      getMaskedKey: vi.fn(async () => (savedKey ? `••••••••••••${savedKey.slice(-4)}` : null)),
      saveApiKey: vi.fn(async (key: string) => {
        savedKey = key.trim();
      }),
      removeApiKey: vi.fn(async () => {
        savedKey = null;
      }),
    } as unknown as CredentialStore;

    dashboardSendSpy = vi.fn();
    petSendSpy = vi.fn();
    windowManager = {
      getPetWindow: () => ({ isDestroyed: () => false, webContents: { send: petSendSpy } }),
      getDashboardWindow: () => ({ isDestroyed: () => false, webContents: { send: dashboardSendSpy } }),
    } as unknown as WindowManager;

    aiService = new AIService(
      settingsStore,
      characterRegistry,
      {} as any,
      {} as any,
      {} as any,
      windowManager,
      credentialStore,
      mockDb
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports disabled status when AI is not configured', async () => {
    const status = await aiService.getStatus();
    expect(status.provider).toBe('disabled');
    expect(status.isConfigured).toBe(false);
    expect(status.credentialStatus).toBe('not_configured');
    expect(status.serviceStatus).toBe('unknown');
    expect(status.status).toBe('not_configured');
  });

  it('provides helpful offline message when chatting with AI disabled', async () => {
    const res = await aiService.chat('Remind me to drink water in 20 minutes');
    expect(res.message.role).toBe('assistant');
    expect(res.message.content).toContain('Reminders tab');
    expect(res.message.content).toContain('disabled');
    expect(mockInteractionsCreate).not.toHaveBeenCalled();
  });

  it('enforces gemini-4-hydrogen over stale persisted ai.model without touching other user settings', async () => {
    settingsDb.set('ai.model', {
      key: 'ai.model',
      value_json: JSON.stringify('gemini-3.8-flash'),
      updated_at: 1000,
    });
    settingsDb.set('pet.currentMood', {
      key: 'pet.currentMood',
      value_json: JSON.stringify('happy'),
      updated_at: 1000,
    });

    const staleSettingsStore = new SettingsStore(mockDb);
    const service = new AIService(
      staleSettingsStore,
      characterRegistry,
      {} as any,
      {} as any,
      {} as any,
      windowManager,
      credentialStore,
      mockDb
    );

    expect(staleSettingsStore.get('ai.model')).toBe(GEMINI_DEFAULT_MODEL);
    expect(staleSettingsStore.get('pet.currentMood')).toBe('happy');

    mockInteractionsCreate.mockResolvedValueOnce({
      id: 'int-hydrogen',
      status: 'completed',
      output_text: 'OK',
    });

    await service.testConnection('AIzaSyHydrogenTestKey123456789012345678');
    expect(mockInteractionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-4-hydrogen' }),
      expect.any(Object)
    );
    expect(metadataDb.get('gemini')?.model).toBe('gemini-4-hydrogen');
  });

  it('activates Gemini and returns true only when saveCredential succeeds verification', async () => {
    mockInteractionsCreate.mockResolvedValueOnce({
      id: 'int-ok',
      status: 'completed',
      output_text: 'OK',
    });

    const verified = await aiService.saveCredential('AIzaSyValidKey12345678901234567890123');
    expect(verified).toBe(true);
    expect(settingsStore.get('ai.provider')).toBe('gemini');

    const status = await aiService.getStatus();
    expect(status.provider).toBe('gemini');
    expect(status.isConfigured).toBe(true);
    expect(status.credentialStatus).toBe('verified');
    expect(status.serviceStatus).toBe('available');
    expect(status.maskedKey).toBe('••••••••••••0123');
  });

  it('saves credential without deleting it or silently activating Gemini when verification fails', async () => {
    mockInteractionsCreate.mockRejectedValueOnce(
      Object.assign(new Error('401 API_KEY_INVALID'), { status: 401 })
    );

    const verified = await aiService.saveCredential('AIzaSyInvalidKey123456789012345678901');
    expect(verified).toBe(false);
    // Provider must remain disabled (not silently activated)
    expect(settingsStore.get('ai.provider')).toBe('disabled');
    // Key remains saved (not deleted)
    expect(credentialStore.removeApiKey).not.toHaveBeenCalled();
    expect(await credentialStore.hasApiKey()).toBe(true);

    const status = await aiService.getStatus();
    expect(status.provider).toBe('disabled');
    expect(status.isConfigured).toBe(true);
    expect(status.credentialStatus).toBe('invalid');
    expect(status.lastErrorCategory).toBe('invalid_credential');
    expect(dashboardSendSpy).toHaveBeenCalledWith(
      'roa:ai:statusChanged',
      expect.objectContaining({
        provider: 'disabled',
        credentialStatus: 'invalid',
      })
    );
  });

  it('deactivates previously active Gemini if replacing key fails verification, without deleting stored key', async () => {
    settingsStore.set('ai.provider', 'gemini');
    mockInteractionsCreate.mockRejectedValueOnce(
      Object.assign(new Error('503 Service Unavailable'), { status: 503 })
    );

    const verified = await aiService.saveCredential('AIzaSyUnverifiedKey123456789012345678');
    expect(verified).toBe(false);
    expect(settingsStore.get('ai.provider')).toBe('disabled');
    expect(await credentialStore.hasApiKey()).toBe(true);
    expect((await aiService.getStatus()).lastErrorCategory).toBe('temporarily_unavailable');
  });

  it('preserves saved credential when standalone testConnection fails', async () => {
    await credentialStore.saveApiKey('AIzaSyExistingKey12345678901234567890');
    settingsStore.set('ai.provider', 'gemini');
    mockInteractionsCreate.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' })
    );

    const res = await aiService.testConnection();
    expect(res.success).toBe(false);
    expect(res.code).toBe('offline');
    expect(credentialStore.removeApiKey).not.toHaveBeenCalled();
    expect(await credentialStore.hasApiKey()).toBe(true);
  });

  it('reports unknown service status when key exists but provider not tested', async () => {
    await credentialStore.saveApiKey('AIzaSyUntestedKey12345678901234567890');
    settingsStore.set('ai.provider', 'gemini');

    const status = await aiService.getStatus();
    expect(status.isConfigured).toBe(true);
    expect(status.credentialStatus).toBe('verified');
    expect(status.serviceStatus).toBe('unknown');
  });

  it('persists and retrieves messages across chat turns and clears history on request', async () => {
    await aiService.chat('Hello companion!');
    const messages = await aiService.getMessages();
    expect(messages.length).toBe(2);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).toBe('Hello companion!');
    expect(messages[1].role).toBe('assistant');

    await aiService.clearConversation();
    expect((await aiService.getMessages()).length).toBe(0);
  });

  it('persists tool calls and tool results in conversation history for Gemini chats', async () => {
    await credentialStore.saveApiKey('AIzaSyToolTestKey12345678901234567890');
    settingsStore.set('ai.provider', 'gemini');

    mockInteractionsCreate
      .mockResolvedValueOnce({
        id: 'int-tool-1',
        status: 'requires_action',
        steps: [
          {
            type: 'function_call',
            id: 'call-time-1',
            name: 'get_current_time',
            arguments: {},
          },
        ],
      })
      .mockResolvedValueOnce({
        id: 'int-tool-2',
        status: 'completed',
        output_text: 'It is currently afternoon.',
      });

    const response = await aiService.chat('What time is it?');
    expect(response.message.content).toBe('It is currently afternoon.');
    expect(response.message.toolCalls).toHaveLength(1);
    expect(response.message.toolResults).toHaveLength(1);

    const stored = await aiService.getMessages();
    expect(stored).toHaveLength(2);
    expect(stored[1].toolCalls?.[0].name).toBe('get_current_time');
    expect(stored[1].toolResults?.[0].callId).toBe('call-time-1');
  });

  it('throws error on empty message', async () => {
    await expect(aiService.chat('')).rejects.toThrow('Message cannot be empty');
    await expect(aiService.chat('   ')).rejects.toThrow('Message cannot be empty');
  });

  it('pushes sanitized status update to dashboard on chat error without corrupting conversation state', async () => {
    const secretKey = 'AIzaSySecretChatKey12345678901234567890';
    await credentialStore.saveApiKey(secretKey);
    settingsStore.set('ai.provider', 'gemini');

    mockInteractionsCreate.mockRejectedValueOnce(
      Object.assign(new Error(`503 Service Unavailable (${secretKey})`), { status: 503 })
    );

    await expect(aiService.chat('Hello Gemini')).rejects.toThrow('temporarily unavailable');

    expect(dashboardSendSpy).toHaveBeenCalledWith(
      'roa:ai:statusChanged',
      expect.objectContaining({
        provider: 'gemini',
        serviceStatus: 'temporarily_unavailable',
        credentialStatus: 'verified',
      })
    );

    // Only the user message should be persisted; no corrupt assistant/tool row
    const stored = await aiService.getMessages();
    expect(stored).toHaveLength(1);
    expect(stored[0].role).toBe('user');
    expect(stored[0].content).toBe('Hello Gemini');

    // Logged error must not expose the API key
    const logged = consoleErrorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(secretKey);
  });

  describe('Ollama provider integration and isolation', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('operates Ollama without requiring Gemini API credentials and preserves Gemini settings', async () => {
      await credentialStore.saveApiKey('AIzaSyExistingGeminiKey1234567890123456');

      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['completion', 'tools'] }), { status: 200 })
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ version: '0.12.0' }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }), { status: 200 })
        );

      await aiService.selectOllamaModel('qwen3:8b');
      const status = await aiService.setProvider('ollama');

      expect(status.provider).toBe('ollama');
      expect(status.isConfigured).toBe(true);
      expect(status.ollamaModel).toBe('qwen3:8b');
      expect(status.maskedKey).toBeUndefined();
      // Gemini model setting must remain untouched
      expect(settingsStore.get('ai.model')).toBe('gemini-4-hydrogen');
      expect(settingsStore.get('ai.ollamaModel')).toBe('qwen3:8b');

      // Remove Gemini key — Ollama must remain configured and functional
      await credentialStore.removeApiKey();
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ message: { role: 'assistant', content: 'Offline local reply' }, done: true }),
            { status: 200 }
          )
        );

      const reply = await aiService.chat('Hello local model');
      expect(reply.message.content).toBe('Offline local reply');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
    });

    it('never falls back to Gemini when Ollama is unreachable', async () => {
      await credentialStore.saveApiKey('AIzaSyValidGeminiKey123456789012345678');
      settingsStore.set('ai.ollamaModel', 'qwen3:8b');
      await aiService.setProvider('ollama');

      fetchMock.mockRejectedValueOnce(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      );

      await expect(aiService.chat('Hello')).rejects.toThrow('Ollama is not running');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();

      const status = await aiService.getStatus();
      expect(status.provider).toBe('ollama');
      expect(status.serviceStatus).toBe('offline');
    });

    it('rejects selecting an uninstalled or embedding-only Ollama model without substituting', async () => {
      settingsStore.set('ai.ollamaModel', 'qwen3:8b');

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [
              { name: 'llama3.2:3b', digest: 'd1' },
              { name: 'nomic-embed-text:latest', digest: 'd2' },
            ],
          }),
          { status: 200 }
        )
      );

      await expect(aiService.selectOllamaModel('nonexistent:7b')).rejects.toThrow('not installed');
      expect(settingsStore.get('ai.ollamaModel')).toBe('qwen3:8b');

      fetchMock
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              models: [{ name: 'nomic-embed-text:latest', digest: 'd2' }],
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['embedding'] }), { status: 200 })
        );

      await expect(aiService.selectOllamaModel('nomic-embed-text:latest')).rejects.toThrow(
        'embedding-only'
      );
      expect(settingsStore.get('ai.ollamaModel')).toBe('qwen3:8b');
    });

    it('routes testConnection to Ollama when ollama provider is active and no Gemini key is passed', async () => {
      settingsStore.set('ai.ollamaModel', 'qwen3:8b');
      await aiService.setProvider('ollama');

      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ version: '0.12.0' }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['completion', 'tools'] }), { status: 200 })
        );

      const res = await aiService.testConnection();
      expect(res).toEqual({ success: true });
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
      expect(metadataDb.get('ollama')?.is_configured).toBe(1);
    });
  });
});
