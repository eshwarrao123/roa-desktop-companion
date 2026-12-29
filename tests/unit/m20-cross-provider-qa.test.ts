import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type Database from 'better-sqlite3';

const mockInteractionsCreate = vi.fn();
const ipcHandlers = new Map<string, (...args: any[]) => any>();

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/mock/path',
    getVersion: () => '1.0.0',
    quit: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
      ipcHandlers.set(channel, handler);
    }),
  },
  Menu: {
    buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
  },
  BrowserWindow: class {},
  powerMonitor: {
    on: vi.fn(),
  },
  Notification: class {
    static isSupported() {
      return true;
    }
    on() {}
    show() {}
  },
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class MockGoogleGenAI {
    public interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

vi.mock('../../src/main/tray', () => ({
  getTrayManager: vi.fn(() => ({
    updateTrayMenu: vi.fn(),
    refresh: vi.fn(),
  })),
}));

import { AIService } from '../../src/main/services/ai/ai-service';
import { SettingsStore } from '../../src/main/services/settings-store';
import { CharacterRegistry } from '../../src/main/services/character-registry';
import { CredentialStore } from '../../src/main/services/ai/credential-store';
import { RemindersRepository } from '../../src/main/services/reminder-engine/reminders.repository';
import { ReminderEventsRepository } from '../../src/main/services/reminder-engine/reminder-events.repository';
import { ReminderEngine } from '../../src/main/services/reminder-engine';
import { TimersRepository } from '../../src/main/services/timer-engine/timers.repository';
import { TimerEngine } from '../../src/main/services/timer-engine';
import { WindowManager } from '../../src/main/window-manager';
import { registerIpcHandlers } from '../../src/main/ipc/handlers';
import type { AIProviderId } from '../../src/shared/types/ai';

describe('M20.4 Cross-Provider Integration & QA Regression Tests', () => {
  let settingsDb: Map<string, { key: string; value_json: string; updated_at: number }>;
  let messagesDb: any[];
  let metadataDb: Map<string, any>;
  let remindersDb: Map<string, any>;
  let eventsDb: Map<string, any>;
  let timersDb: Map<string, any>;
  let mockDb: Database.Database;
  let storedKey: string | null;
  let credentialStore: CredentialStore;
  let characterRegistry: CharacterRegistry;
  let dashboardSendSpy: ReturnType<typeof vi.fn>;
  let petSendSpy: ReturnType<typeof vi.fn>;
  let windowManager: WindowManager;
  let fetchMock: ReturnType<typeof vi.fn>;
  let reminderEngines: ReminderEngine[];
  let timerEngines: TimerEngine[];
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
        if (sql.includes('INSERT INTO reminders')) {
          return {
            run: (...args: any[]) => {
              const [
                id,
                title,
                description,
                schedule_type,
                schedule_data,
                timezone,
                enabled,
                next_run_at,
                last_run_at,
                created_at,
                updated_at,
                metadata_json,
              ] = args;
              remindersDb.set(id, {
                id,
                title,
                description,
                schedule_type,
                schedule_data,
                timezone,
                enabled,
                next_run_at,
                last_run_at,
                created_at,
                updated_at,
                metadata_json,
              });
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('SELECT * FROM reminders WHERE id = ?')) {
          return { get: (id: string) => remindersDb.get(id) };
        }
        if (sql.includes('SELECT * FROM reminders WHERE enabled = 1')) {
          return { all: () => Array.from(remindersDb.values()).filter((r) => r.enabled) };
        }
        if (sql.includes('SELECT * FROM reminders ORDER BY next_run_at ASC')) {
          return {
            all: () =>
              Array.from(remindersDb.values()).sort((a, b) => a.next_run_at - b.next_run_at),
          };
        }
        if (sql.includes('UPDATE reminders SET') && sql.includes('title = ?')) {
          return {
            run: (...args: any[]) => {
              const [
                title,
                description,
                schedule_type,
                schedule_data,
                timezone,
                enabled,
                next_run_at,
                last_run_at,
                updated_at,
                metadata_json,
                id,
              ] = args;
              const existing = remindersDb.get(id);
              if (!existing) return { changes: 0 };
              remindersDb.set(id, {
                ...existing,
                title,
                description,
                schedule_type,
                schedule_data,
                timezone,
                enabled,
                next_run_at,
                last_run_at,
                updated_at,
                metadata_json,
              });
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('UPDATE reminders SET') && sql.includes('enabled = ?')) {
          return {
            run: (enabled: number, updated_at: number, id: string) => {
              const existing = remindersDb.get(id);
              if (!existing) return { changes: 0 };
              remindersDb.set(id, { ...existing, enabled, updated_at });
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('DELETE FROM reminders WHERE id = ?')) {
          return {
            run: (id: string) => ({ changes: remindersDb.delete(id) ? 1 : 0 }),
          };
        }
        if (sql.includes('INSERT INTO reminder_events')) {
          return {
            run: (...args: any[]) => {
              eventsDb.set(args[0], args);
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('INSERT INTO timers')) {
          return {
            run: (...args: any[]) => {
              const [
                id,
                label,
                type,
                duration_ms,
                started_at,
                ends_at,
                remaining_ms,
                state,
                pomodoro_phase,
                pomodoro_cycle,
                created_at,
                updated_at,
              ] = args;
              timersDb.set(id, {
                id,
                label,
                type,
                duration_ms,
                started_at,
                ends_at,
                remaining_ms,
                state,
                pomodoro_phase,
                pomodoro_cycle,
                created_at,
                updated_at,
              });
              return { changes: 1 };
            },
          };
        }
        if (sql.includes('SELECT * FROM timers WHERE id = ?')) {
          return { get: (id: string) => timersDb.get(id) };
        }
        if (sql.includes("SELECT * FROM timers WHERE state IN ('running', 'paused')")) {
          return {
            get: (...args: any[]) => {
              const type = args[0];
              return Array.from(timersDb.values())
                .filter((t) => (t.state === 'running' || t.state === 'paused') && (!type || t.type === type))
                .sort((a, b) => b.updated_at - a.updated_at)[0];
            },
          };
        }
        if (sql.includes("SELECT * FROM timers WHERE state = 'running'")) {
          return {
            all: () => Array.from(timersDb.values()).filter((t) => t.state === 'running'),
          };
        }
        if (sql.includes('SELECT * FROM timers ORDER BY created_at DESC')) {
          return {
            all: (limit: number) =>
              Array.from(timersDb.values())
                .sort((a, b) => b.created_at - a.created_at)
                .slice(0, limit),
          };
        }
        if (sql.includes('UPDATE timers SET')) {
          return {
            run: (...args: any[]) => {
              const id = args[args.length - 1];
              const existing = timersDb.get(id);
              if (!existing) return { changes: 0 };
              const fieldsMatch = sql.match(/UPDATE timers SET\s+([\s\S]*?)\s+WHERE id = \?/);
              if (fieldsMatch) {
                const cols = fieldsMatch[1].split(',').map((c) => c.trim().split(' = ?')[0]);
                const next = { ...existing };
                cols.forEach((col, idx) => {
                  next[col] = args[idx];
                });
                timersDb.set(id, next);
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

  function createStack() {
    const settingsStore = new SettingsStore(mockDb);
    const remindersRepo = new RemindersRepository(mockDb);
    const eventsRepo = new ReminderEventsRepository(mockDb);
    const reminderEngine = new ReminderEngine(remindersRepo, eventsRepo, windowManager);
    const timersRepo = new TimersRepository(mockDb);
    const timerEngine = new TimerEngine(timersRepo, windowManager, settingsStore);
    const systemService = {
      getBatteryStatus: vi.fn(async () => ({ level: 85, charging: true })),
      getIdleStatus: vi.fn(async () => ({ idleSeconds: 0, state: 'active' })),
      getShortcutStatus: vi.fn(() => ({ registered: true, accelerator: 'CommandOrControl+Shift+R' })),
    } as any;
    const aiService = new AIService(
      settingsStore,
      characterRegistry,
      reminderEngine,
      timerEngine,
      systemService,
      windowManager,
      credentialStore,
      mockDb
    );
    reminderEngines.push(reminderEngine);
    timerEngines.push(timerEngine);
    return { settingsStore, reminderEngine, timerEngine, systemService, aiService };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    ipcHandlers.clear();
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    settingsDb = new Map();
    messagesDb = [];
    metadataDb = new Map();
    remindersDb = new Map();
    eventsDb = new Map();
    timersDb = new Map();
    reminderEngines = [];
    timerEngines = [];
    storedKey = null;

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    mockDb = buildMockDb();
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
    reminderEngines.forEach((e) => e.shutdown());
    timerEngines.forEach((e) => e.shutdown());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('Defect 1 regression: AIService.removeCredential()', () => {
    it('keeps Ollama active and broadcasts statusChanged when removing a Gemini API key', async () => {
      const { settingsStore, aiService } = createStack();
      await credentialStore.saveApiKey('AIzaSyGeminiKeyToRemove123456789012345');
      settingsStore.set('ai.ollamaModel', 'qwen2.5:3b');
      await aiService.setProvider('ollama');
      dashboardSendSpy.mockClear();

      expect(await aiService.removeCredential()).toBe(true);
      expect(settingsStore.get('ai.provider')).toBe('ollama');
      expect(await credentialStore.hasApiKey()).toBe(false);
      expect(dashboardSendSpy).toHaveBeenCalledWith(
        'roa:ai:statusChanged',
        expect.objectContaining({
          provider: 'ollama',
          credentialStatus: 'not_configured',
          ollamaModel: 'qwen2.5:3b',
        })
      );
    });

    it('disables Gemini and broadcasts statusChanged when removing key while Gemini is active', async () => {
      const { settingsStore, aiService } = createStack();
      await credentialStore.saveApiKey('AIzaSyGeminiActiveKey12345678901234567');
      await aiService.setProvider('gemini');
      dashboardSendSpy.mockClear();

      expect(await aiService.removeCredential()).toBe(true);
      expect(settingsStore.get('ai.provider')).toBe('disabled');
      expect(dashboardSendSpy).toHaveBeenCalledWith(
        'roa:ai:statusChanged',
        expect.objectContaining({
          provider: 'disabled',
          credentialStatus: 'not_configured',
        })
      );
    });
  });

  describe('Defect 2 regression: roa:settings:set IPC Zod validation', () => {
    it('rejects unknown setting keys and invalid values while permitting valid settings', async () => {
      const { settingsStore, reminderEngine, timerEngine, systemService, aiService } = createStack();
      registerIpcHandlers(
        windowManager,
        settingsStore,
        characterRegistry,
        reminderEngine,
        timerEngine,
        systemService,
        aiService
      );

      const settingsSet = ipcHandlers.get('roa:settings:set');
      const setProvider = ipcHandlers.get('roa:ai:setProvider');
      expect(settingsSet).toBeTypeOf('function');
      expect(setProvider).toBeTypeOf('function');

      await expect(settingsSet!({}, 'unknown.setting', 'x')).rejects.toThrow('Unknown setting key');
      await expect(settingsSet!({}, '__proto__', { polluted: true })).rejects.toThrow('Unknown setting key');
      await expect(settingsSet!({}, 'ai.provider', 'openai')).rejects.toThrow();
      await expect(settingsSet!({}, 'ai.ollamaModel', 12345)).rejects.toThrow();
      await expect(setProvider!({}, 'anthropic')).rejects.toThrow();

      expect(settingsStore.get('ai.provider')).toBe('disabled');

      await settingsSet!({}, 'ai.ollamaModel', 'qwen2.5:3b');
      await settingsSet!({}, 'ai.provider', 'ollama');
      expect(settingsStore.get('ai.ollamaModel')).toBe('qwen2.5:3b');
      expect(settingsStore.get('ai.provider')).toBe('ollama');
    });
  });

  describe('Complete 6-transition provider switching matrix', () => {
    it('preserves credentials, Ollama model, Hydrogen policy, and history across all 6 transitions', async () => {
      const { settingsStore, aiService } = createStack();

      mockInteractionsCreate.mockResolvedValueOnce({
        id: 'int-verify',
        status: 'completed',
        output_text: 'OK',
      });
      await aiService.saveCredential('AIzaSyMatrixKey12345678901234567890123');
      settingsStore.set('ai.ollamaModel', 'qwen2.5:3b');

      // Seed conversation history
      mockInteractionsCreate.mockResolvedValueOnce({
        id: 'int-seed',
        status: 'completed',
        output_text: 'Seed reply',
      });
      await aiService.chat('Seed message');
      const initialMessageCount = (await aiService.getMessages()).length;
      expect(initialMessageCount).toBe(2);

      const transitions: Array<[AIProviderId, AIProviderId]> = [
        ['gemini', 'ollama'],
        ['ollama', 'gemini'],
        ['gemini', 'disabled'],
        ['disabled', 'gemini'],
        ['gemini', 'ollama'],
        ['ollama', 'disabled'],
        ['disabled', 'ollama'],
      ];

      for (const [from, to] of transitions) {
        expect(settingsStore.get('ai.provider')).toBe(from);
        dashboardSendSpy.mockClear();

        const status = await aiService.setProvider(to);
        expect(status.provider).toBe(to);
        expect(settingsStore.get('ai.provider')).toBe(to);
        expect(settingsStore.get('ai.model')).toBe('gemini-4-hydrogen');
        expect(settingsStore.get('ai.ollamaModel')).toBe('qwen2.5:3b');
        expect(await credentialStore.hasApiKey()).toBe(true);
        expect(await aiService.getMessages()).toHaveLength(initialMessageCount);
        expect(dashboardSendSpy).toHaveBeenCalledWith(
          'roa:ai:statusChanged',
          expect.objectContaining({ provider: to })
        );
      }

      // No unexpected network/SDK calls during pure provider switches
      expect(mockInteractionsCreate).toHaveBeenCalledTimes(2);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('Real ReminderEngine & TimerEngine tool execution via AIService', () => {
    it('executes get_current_time, create_reminder, and start_timer through Gemini and mutates real engine state', async () => {
      const { settingsStore, reminderEngine, timerEngine, aiService } = createStack();
      await credentialStore.saveApiKey('AIzaSyGeminiToolKey1234567890123456789');
      settingsStore.set('ai.provider', 'gemini');

      mockInteractionsCreate
        .mockResolvedValueOnce({
          id: 'int-gemini-tools-1',
          status: 'requires_action',
          steps: [
            { type: 'function_call', id: 'g-time', name: 'get_current_time', arguments: {} },
            {
              type: 'function_call',
              id: 'g-rem',
              name: 'create_reminder',
              arguments: {
                title: 'Stretch break',
                schedule_type: 'daily',
                schedule_data: '15:30',
              },
            },
            {
              type: 'function_call',
              id: 'g-timer',
              name: 'start_timer',
              arguments: { label: 'Quick focus', duration_minutes: 10 },
            },
          ],
        })
        .mockResolvedValueOnce({
          id: 'int-gemini-tools-2',
          status: 'completed',
          output_text: 'Checked the time, created your daily reminder, and started a 10-minute timer.',
        });

      const res = await aiService.chat('Check the time, remind me to stretch daily at 15:30, and start a 10 min timer');
      expect(res.message.content).toContain('10-minute timer');
      expect(res.message.toolCalls).toHaveLength(3);
      expect(res.message.toolResults).toHaveLength(3);
      expect(res.message.toolResults?.every((tr) => tr.isError !== true)).toBe(true);

      const reminders = reminderEngine.list();
      expect(reminders).toHaveLength(1);
      expect(reminders[0].title).toBe('Stretch break');
      expect(reminders[0].schedule_type).toBe('daily');
      expect(reminders[0].schedule_data).toEqual({ time: '15:30' });

      const activeTimer = timerEngine.getActiveTimer();
      expect(activeTimer).not.toBeNull();
      expect(activeTimer?.label).toBe('Quick focus');
      expect(activeTimer?.duration_ms).toBe(10 * 60 * 1000);
      expect(activeTimer?.state).toBe('running');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('executes get_current_time, create_reminder, and start_timer through Ollama and mutates real engine state', async () => {
      const { settingsStore, reminderEngine, timerEngine, aiService } = createStack();
      settingsStore.set('ai.ollamaModel', 'qwen2.5:3b');
      settingsStore.set('ai.provider', 'ollama');

      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen2.5:3b', digest: 'd-qwen' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['completion', 'tools'] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { function: { name: 'get_current_time', arguments: {} } },
                  {
                    function: {
                      name: 'create_reminder',
                      arguments: {
                        title: 'Drink water',
                        schedule_type: 'interval',
                        schedule_data: '45m',
                      },
                    },
                  },
                  {
                    function: {
                      name: 'start_timer',
                      arguments: { label: 'Tea timer', duration_minutes: 5 },
                    },
                  },
                ],
              },
              done: true,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: { role: 'assistant', content: 'All three actions completed locally.' },
              done: true,
            }),
            { status: 200 }
          )
        );

      const res = await aiService.chat('Check time, remind me to drink water every 45m, start a 5m tea timer');
      expect(res.message.content).toBe('All three actions completed locally.');
      expect(res.message.toolCalls).toHaveLength(3);
      expect(res.message.toolResults).toHaveLength(3);

      // Verify follow-up POST /api/chat carried all tool result messages with tool_name
      const followUpBody = JSON.parse(String(fetchMock.mock.calls[3][1]?.body));
      const toolMsgs = followUpBody.messages.filter((m: any) => m.role === 'tool');
      expect(toolMsgs.map((m: any) => m.tool_name)).toEqual([
        'get_current_time',
        'create_reminder',
        'start_timer',
      ]);

      const reminders = reminderEngine.list();
      expect(reminders).toHaveLength(1);
      expect(reminders[0].title).toBe('Drink water');
      expect(reminders[0].schedule_data).toEqual({ intervalMinutes: 45 });

      const activeTimer = timerEngine.getActiveTimer();
      expect(activeTimer?.label).toBe('Tea timer');
      expect(activeTimer?.duration_ms).toBe(5 * 60 * 1000);
      expect(activeTimer?.state).toBe('running');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
    });
  });

  describe('Disabled-mode productivity independence, offline recovery, and failed continuations', () => {
    it('supports full local reminder, timer, and Pomodoro workflows when AI is disabled', async () => {
      const { settingsStore, reminderEngine, timerEngine, aiService } = createStack();
      expect(settingsStore.get('ai.provider')).toBe('disabled');

      // Reminder lifecycle
      const created = reminderEngine.create({
        title: 'Stand up',
        schedule_type: 'daily',
        schedule_data: { time: '11:00' },
        enabled: true,
      });
      const updated = reminderEngine.update(created.id, { title: 'Stand up & stretch', enabled: false });
      expect(updated.title).toBe('Stand up & stretch');
      expect(updated.enabled).toBe(false);
      reminderEngine.delete(created.id);
      expect(reminderEngine.list()).toHaveLength(0);

      // Countdown timer lifecycle
      const timer = timerEngine.createTimer({ label: 'Focus', type: 'countdown', duration_ms: 60_000 });
      expect(timerEngine.startTimer(timer.id).state).toBe('running');
      expect(timerEngine.pauseTimer(timer.id).state).toBe('paused');
      expect(timerEngine.resumeTimer(timer.id).state).toBe('running');
      timerEngine.cancelTimer(timer.id);
      expect(timerEngine.getTimer(timer.id)?.state).toBe('cancelled');

      // Pomodoro lifecycle
      const pomo = timerEngine.startPomodoro('focus');
      expect(pomo.phase).toBe('focus');
      expect(pomo.activeTimer?.state).toBe('running');
      expect(timerEngine.pausePomodoro().activeTimer?.state).toBe('paused');
      expect(timerEngine.resumePomodoro().activeTimer?.state).toBe('running');

      // Disabled chat still returns guidance without any AI network calls
      const chatRes = await aiService.chat('Help with a reminder');
      expect(chatRes.message.content).toContain('disabled');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('recovers cleanly when Ollama goes offline and later comes back online without Gemini fallback', async () => {
      const { settingsStore, aiService } = createStack();
      await credentialStore.saveApiKey('AIzaSyFallbackForbiddenKey123456789012');
      settingsStore.set('ai.ollamaModel', 'qwen2.5:3b');
      await aiService.setProvider('ollama');

      // Offline
      fetchMock.mockRejectedValueOnce(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      );
      await expect(aiService.chat('Hello while offline')).rejects.toThrow('Ollama is not running');
      expect((await aiService.getStatus()).serviceStatus).toBe('offline');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
      expect(await aiService.getMessages()).toHaveLength(1); // Only user msg, no fake reply

      // Retry after Ollama starts back up
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ version: '0.40.26' }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen2.5:3b', digest: 'd-qwen' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['completion', 'tools'] }), { status: 200 })
        );
      expect(await aiService.testConnection()).toEqual({ success: true });
      expect((await aiService.getStatus()).serviceStatus).toBe('available');

      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'qwen2.5:3b', digest: 'd-qwen' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: { role: 'assistant', content: 'Recovered local chat!' },
              done: true,
            }),
            { status: 200 }
          )
        );
      const reply = await aiService.chat('Hello again');
      expect(reply.message.content).toBe('Recovered local chat!');
      expect(mockInteractionsCreate).not.toHaveBeenCalled();
    });

    it('never reports false success when Gemini tool continuation fails or Ollama model lacks tools', async () => {
      const { settingsStore, aiService } = createStack();
      const secretKey = 'AIzaSyToolContFailKey12345678901234567';
      await credentialStore.saveApiKey(secretKey);
      settingsStore.set('ai.provider', 'gemini');

      mockInteractionsCreate
        .mockResolvedValueOnce({
          id: 'int-step-1',
          status: 'requires_action',
          steps: [{ type: 'function_call', id: 'c1', name: 'get_current_time', arguments: {} }],
        })
        .mockRejectedValueOnce(
          Object.assign(new Error(`503 Service Unavailable (${secretKey})`), { status: 503 })
        );

      await expect(aiService.chat('What time is it?')).rejects.toThrow('temporarily unavailable');
      expect(await aiService.getMessages()).toHaveLength(1);
      expect(consoleErrorSpy.mock.calls.flat().join(' ')).not.toContain(secretKey);

      // Ollama non-tool chat model omits tools and does not fall back to Gemini
      settingsStore.set('ai.ollamaModel', 'tiny-chat:1b');
      await aiService.setProvider('ollama');

      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ models: [{ name: 'tiny-chat:1b', digest: 'd-tiny' }] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ capabilities: ['completion'] }), { status: 200 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: { role: 'assistant', content: 'I can chat, but cannot execute tools.' },
              done: true,
            }),
            { status: 200 }
          )
        );

      const ollamaRes = await aiService.chat('Remind me to stretch');
      const reqBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
      expect(reqBody.tools).toBeUndefined();
      expect(ollamaRes.message.toolCalls).toBeUndefined();
      expect(remindersDb.size).toBe(0);
    });
  });
});
