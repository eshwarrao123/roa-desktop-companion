import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { AIService } from '../../src/main/services/ai/ai-service';
import { SettingsStore } from '../../src/main/services/settings-store';
import { CharacterRegistry } from '../../src/main/services/character-registry';
import { CredentialStore } from '../../src/main/services/ai/credential-store';
import { WindowManager } from '../../src/main/window-manager';

const mockInteractionsCreate = vi.fn();

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    public interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

describe('AI Provider Switching & Synchronization (M20.3)', () => {
  let settingsDb: Map<string, { key: string; value_json: string; updated_at: number }>;
  let messagesDb: any[];
  let metadataDb: Map<string, any>;
  let mockDb: Database.Database;
  let storedKey: string | null;
  let credentialStore: CredentialStore;
  let characterRegistry: CharacterRegistry;
  let dashboardSendSpy: ReturnType<typeof vi.fn>;
  let petSendSpy: ReturnType<typeof vi.fn>;
  let windowManager: WindowManager;
  let fetchMock: ReturnType<typeof vi.fn>;

  function createService() {
    const settingsStore = new SettingsStore(mockDb);
    const service = new AIService(
      settingsStore,
      characterRegistry,
      {} as any,
      {} as any,
      {} as any,
      windowManager,
      credentialStore,
      mockDb
    );
    return { settingsStore, service };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    settingsDb = new Map();
    messagesDb = [];
    metadataDb = new Map();
    storedKey = null;

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    mockDb = {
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
          return { all: () => messagesDb };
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
        if (sql.includes('SELECT last_tested_at, last_error_category FROM ai_provider_metadata')) {
          return { get: (providerId: string) => metadataDb.get(providerId) };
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
        return {
          run: () => ({ changes: 1 }),
          get: () => undefined,
          all: () => [],
        };
      },
    } as unknown as Database.Database;

    characterRegistry = {
      getActive: () => ({ name: 'Roa Cat', personality: { playful: 0.9 } }),
    } as unknown as CharacterRegistry;

    credentialStore = {
      hasApiKey: vi.fn(async () => Boolean(storedKey)),
      getApiKey: vi.fn(async () => storedKey),
      getMaskedKey: vi.fn(async () => (storedKey ? `••••••••••••${storedKey.slice(-4)}` : null)),
      saveApiKey: vi.fn(async (key: string) => {
        storedKey = key.trim();
      }),
      removeApiKey: vi.fn(async () => {
        storedKey = null;
      }),
    } as unknown as CredentialStore;

    dashboardSendSpy = vi.fn();
    petSendSpy = vi.fn();
    windowManager = {
      getPetWindow: () => ({ isDestroyed: () => false, webContents: { send: petSendSpy } }),
      getDashboardWindow: () => ({ isDestroyed: () => false, webContents: { send: dashboardSendSpy } }),
    } as unknown as WindowManager;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('persists provider, Gemini credentials, Ollama model, and conversation history across switches and reload', async () => {
    const { settingsStore, service } = createService();

    // 1. Save verified Gemini credential
    mockInteractionsCreate.mockResolvedValueOnce({ id: 'int-1', status: 'completed', output_text: 'OK' });
    expect(await service.saveCredential('AIzaSySwitchTestKey123456789012345678')).toBe(true);
    expect((await service.getStatus()).provider).toBe('gemini');

    // Add a conversation turn under Gemini
    mockInteractionsCreate.mockResolvedValueOnce({
      id: 'int-2',
      status: 'completed',
      output_text: 'Gemini reply',
    });
    await service.chat('Hello from Gemini');
    expect(await service.getMessages()).toHaveLength(2);

    // 2. Select an installed Ollama model & switch to Ollama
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

    await service.selectOllamaModel('qwen3:8b');
    const ollamaStatus = await service.setProvider('ollama');
    expect(ollamaStatus.provider).toBe('ollama');
    expect(ollamaStatus.ollamaModel).toBe('qwen3:8b');
    expect(settingsStore.get('ai.model')).toBe('gemini-4-hydrogen');
    expect(await credentialStore.hasApiKey()).toBe(true);
    expect(await service.getMessages()).toHaveLength(2);

    // 3. Switch to Disabled without deleting credentials, model selection, or history
    const disabledStatus = await service.setProvider('disabled');
    expect(disabledStatus.provider).toBe('disabled');
    expect(await credentialStore.hasApiKey()).toBe(true);
    expect(settingsStore.get('ai.ollamaModel')).toBe('qwen3:8b');
    expect(await service.getMessages()).toHaveLength(2);

    // 4. Simulate app reload (new SettingsStore + AIService over same DB)
    const reloaded = createService();
    expect(reloaded.settingsStore.get('ai.provider')).toBe('disabled');
    expect(reloaded.settingsStore.get('ai.ollamaModel')).toBe('qwen3:8b');
    expect(reloaded.settingsStore.get('ai.model')).toBe('gemini-4-hydrogen');

    // Switch back to Ollama and verify restored state
    const restoredOllama = await reloaded.service.setProvider('ollama');
    expect(restoredOllama.provider).toBe('ollama');
    expect(restoredOllama.ollamaModel).toBe('qwen3:8b');
    expect(await reloaded.service.getMessages()).toHaveLength(2);
  });

  it('rejects unsupported provider values without modifying active provider or triggering fallback', async () => {
    const { settingsStore, service } = createService();
    await service.setProvider('disabled');

    await expect(service.setProvider('unknown' as any)).rejects.toThrow('Unsupported AI provider');
    expect(settingsStore.get('ai.provider')).toBe('disabled');
  });

  it('does not substitute a missing Ollama model on reload or inspect', async () => {
    settingsDb.set('ai.provider', {
      key: 'ai.provider',
      value_json: JSON.stringify('ollama'),
      updated_at: 1000,
    });
    settingsDb.set('ai.ollamaModel', {
      key: 'ai.ollamaModel',
      value_json: JSON.stringify('deleted-model:latest'),
      updated_at: 1000,
    });

    const { settingsStore, service } = createService();

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: '0.12.0' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', digest: 'd1' }] }), { status: 200 })
      );

    const inspection = await service.inspectOllama();
    expect(inspection.reachable).toBe(true);
    expect(inspection.selectedModel).toBe('deleted-model:latest');
    expect(inspection.selectedModelInstalled).toBe(false);
    expect(inspection.errorCode).toBe('error');
    expect(settingsStore.get('ai.ollamaModel')).toBe('deleted-model:latest');
  });

  it('emits settings change events when provider or Ollama model changes (M18 synchronization)', async () => {
    const { settingsStore, service } = createService();
    const changeSpy = vi.fn();
    settingsStore.on('change', changeSpy);

    await service.setProvider('ollama');
    expect(changeSpy).toHaveBeenCalledWith({ 'ai.provider': 'ollama' });
    expect(dashboardSendSpy).toHaveBeenCalledWith(
      'roa:ai:statusChanged',
      expect.objectContaining({ provider: 'ollama' })
    );
  });

  it('keeps local chat responses working in disabled mode without touching cloud or local runtimes', async () => {
    const { service } = createService();
    const reply = await service.chat('Start a 25 minute timer');
    expect(reply.message.content).toContain('disabled');
    expect(reply.message.content).toContain('Timers tab');
    expect(mockInteractionsCreate).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
