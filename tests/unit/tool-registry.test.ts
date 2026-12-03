import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ToolRegistry, ToolContext } from '../../src/main/services/ai/tools/registry';
import {
  registerDefaultTools,
  normalizeReminderScheduleData,
} from '../../src/main/services/ai/tools/implementations';
import { ReminderEngine } from '../../src/main/services/reminder-engine';
import { parseScheduleData, Reminder } from '../../src/shared/types/reminders';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/mock/path' },
  powerMonitor: { on: vi.fn() },
  Notification: class {
    static isSupported() {
      return false;
    }
    on() {}
    show() {}
  },
}));

describe('ToolRegistry & Implementations', () => {
  let registry: ToolRegistry;
  let mockContext: ToolContext;
  let realReminderEngine: ReminderEngine;
  let storedReminders: Reminder[];

  beforeEach(() => {
    registry = new ToolRegistry();
    registerDefaultTools(registry);
    storedReminders = [];

    const stubRemindersRepo = {
      create: vi.fn((r: Reminder) => {
        storedReminders.push(r);
        return r;
      }),
      listAll: vi.fn(() => storedReminders),
      getById: vi.fn((id: string) => storedReminders.find((r) => r.id === id) ?? null),
      update: vi.fn((id: string, updates: Partial<Reminder>) => {
        const idx = storedReminders.findIndex((r) => r.id === id);
        if (idx === -1) return null;
        storedReminders[idx] = { ...storedReminders[idx], ...updates };
        return storedReminders[idx];
      }),
      delete: vi.fn((id: string) => {
        storedReminders = storedReminders.filter((r) => r.id !== id);
        return true;
      }),
      getEnabledReminders: vi.fn(() => storedReminders.filter((r) => r.enabled)),
      getOverdueReminders: vi.fn(() => []),
    } as any;

    const stubEventsRepo = {
      logEvent: vi.fn(),
      getHistoryForReminder: vi.fn(() => []),
    } as any;

    const stubWindowManager = {
      getPetWindow: () => null,
      getDashboardWindow: () => null,
    } as any;

    realReminderEngine = new ReminderEngine(stubRemindersRepo, stubEventsRepo, stubWindowManager);

    mockContext = {
      reminderEngine: realReminderEngine,
      timerEngine: {
        createTimer: vi.fn((input: { label: string; duration_ms: number; type: string }) => ({
          id: 'timer-1',
          label: input.label,
          type: input.type,
          duration_ms: input.duration_ms,
          remaining_ms: input.duration_ms,
          state: 'idle',
        })),
        startTimer: vi.fn((id: string) => ({
          id,
          label: 'Study',
          type: 'countdown',
          state: 'running',
          ends_at: Date.now() + 1500000,
        })),
        pauseTimer: vi.fn((id: string) => ({ id, label: 'Study', state: 'paused' })),
        cancelTimer: vi.fn(),
        getTimer: vi.fn((id: string) =>
          id === 'timer-1'
            ? { id: 'timer-1', label: 'Study', type: 'countdown', state: 'running', remaining_ms: 1500000 }
            : null
        ),
        getActiveTimer: vi.fn().mockReturnValue({
          id: 'timer-1',
          label: 'Study',
          type: 'countdown',
          state: 'running',
          remaining_ms: 1500000,
        }),
        getPomodoroState: vi.fn().mockReturnValue({
          activeTimer: null,
          phase: 'focus',
          completedCycles: 0,
          focusDurationMinutes: 25,
          shortBreakMinutes: 5,
          longBreakMinutes: 15,
          longBreakInterval: 4,
        }),
        startPomodoro: vi.fn().mockReturnValue({
          activeTimer: {
            id: 'pomo-1',
            label: 'Pomodoro Focus',
            type: 'pomodoro',
            state: 'running',
            remaining_ms: 1500000,
          },
          phase: 'focus',
          completedCycles: 0,
          focusDurationMinutes: 25,
          shortBreakMinutes: 5,
          longBreakMinutes: 15,
          longBreakInterval: 4,
        }),
        pausePomodoro: vi.fn(),
        resetPomodoro: vi.fn(),
      } as any,
      systemService: {
        getBatteryStatus: vi.fn().mockResolvedValue({
          percent: 85,
          isOnBattery: false,
          isCharging: true,
        }),
      } as any,
      settingsStore: {
        get: vi.fn().mockReturnValue('idle'),
      } as any,
      characterRegistry: {
        getActive: vi.fn().mockReturnValue({ name: 'Poyo', personality: { cheerful: 0.9 } }),
      } as any,
    };
  });

  afterEach(() => {
    realReminderEngine.shutdown();
  });

  it('registers all 10 safe application tools', () => {
    const tools = registry.getAll();
    expect(tools.length).toBe(10);

    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'create_reminder',
        'list_reminders',
        'update_reminder',
        'delete_reminder',
        'snooze_reminder',
        'start_timer',
        'stop_timer',
        'get_current_time',
        'get_battery_status',
        'get_today_summary',
      ])
    );
  });

  it('rejects tools not in the allowlist', async () => {
    const res = await registry.execute('arbitrary_bash_command', {}, mockContext);
    expect(res.success).toBe(false);
    expect(res.error).toContain('not in the allowlist');
  });

  it('validates tool arguments with Zod before execution', async () => {
    const res = await registry.execute('create_reminder', { title: '' }, mockContext);
    expect(res.success).toBe(false);
    expect(res.error).toContain('validation failed');
  });

  describe('normalizeReminderScheduleData & real ReminderEngine compatibility', () => {
    it('normalizes one_time ISO strings and millisecond timestamps for parseScheduleData', () => {
      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const isoNormalized = normalizeReminderScheduleData('one_time', futureIso);
      expect(parseScheduleData('one_time', isoNormalized)).toEqual({
        targetTimestamp: Math.trunc(Date.parse(futureIso)),
      });

      const msTarget = Date.now() + 7200_000;
      const msNormalized = normalizeReminderScheduleData('one_time', String(msTarget));
      expect(parseScheduleData('one_time', msNormalized)).toEqual({
        targetTimestamp: msTarget,
      });
    });

    it('normalizes interval durations (m, h, d, plain minutes)', () => {
      expect(parseScheduleData('interval', normalizeReminderScheduleData('interval', '30m'))).toEqual({
        intervalMinutes: 30,
      });
      expect(parseScheduleData('interval', normalizeReminderScheduleData('interval', '2h'))).toEqual({
        intervalMinutes: 120,
      });
      expect(parseScheduleData('interval', normalizeReminderScheduleData('interval', '1d'))).toEqual({
        intervalMinutes: 1440,
      });
      expect(parseScheduleData('interval', normalizeReminderScheduleData('interval', '15'))).toEqual({
        intervalMinutes: 15,
      });
    });

    it('normalizes daily and weekly schedules', () => {
      expect(parseScheduleData('daily', normalizeReminderScheduleData('daily', '9:05'))).toEqual({
        time: '09:05',
      });
      expect(parseScheduleData('daily', normalizeReminderScheduleData('daily', '2:30 PM'))).toEqual({
        time: '14:30',
      });
      expect(
        parseScheduleData('weekly', normalizeReminderScheduleData('weekly', 'Monday 10:00'))
      ).toEqual({
        dayOfWeek: 1,
        time: '10:00',
      });
      expect(
        parseScheduleData('weekly', normalizeReminderScheduleData('weekly', 'Fri 6:15 pm'))
      ).toEqual({
        dayOfWeek: 5,
        time: '18:15',
      });
    });

    it('executes create_reminder through real ReminderEngine for all supported schedule types', async () => {
      const intervalRes = await registry.execute(
        'create_reminder',
        { title: 'Drink water', schedule_type: 'interval', schedule_data: '30m' },
        mockContext
      );
      expect(intervalRes.success).toBe(true);
      expect((intervalRes.result as any).reminder.schedule_data).toEqual({ intervalMinutes: 30 });

      const dailyRes = await registry.execute(
        'create_reminder',
        { title: 'Standup', schedule_type: 'daily', schedule_data: '09:30' },
        mockContext
      );
      expect(dailyRes.success).toBe(true);
      expect((dailyRes.result as any).reminder.schedule_data).toEqual({ time: '09:30' });

      const weeklyRes = await registry.execute(
        'create_reminder',
        { title: 'Review', schedule_type: 'weekly', schedule_data: 'Monday 10:00' },
        mockContext
      );
      expect(weeklyRes.success).toBe(true);
      expect((weeklyRes.result as any).reminder.schedule_data).toEqual({
        dayOfWeek: 1,
        time: '10:00',
      });

      const oneTimeIso = new Date(Date.now() + 600_000).toISOString();
      const oneTimeRes = await registry.execute(
        'create_reminder',
        { title: 'Call', schedule_type: 'one_time', schedule_data: oneTimeIso },
        mockContext
      );
      expect(oneTimeRes.success).toBe(true);
      expect((oneTimeRes.result as any).reminder.schedule_data).toEqual({
        targetTimestamp: Math.trunc(Date.parse(oneTimeIso)),
      });

      expect(storedReminders).toHaveLength(4);
    });

    it('returns sanitized errors for invalid schedule inputs without creating reminders', async () => {
      const badInterval = await registry.execute(
        'create_reminder',
        { title: 'Bad', schedule_type: 'interval', schedule_data: '0m' },
        mockContext
      );
      expect(badInterval.success).toBe(false);
      expect(badInterval.error).toContain('between 1 and 10080');

      const badTooLong = await registry.execute(
        'create_reminder',
        { title: 'Bad', schedule_type: 'interval', schedule_data: '99999m' },
        mockContext
      );
      expect(badTooLong.success).toBe(false);

      const badDaily = await registry.execute(
        'create_reminder',
        { title: 'Bad', schedule_type: 'daily', schedule_data: '25:00' },
        mockContext
      );
      expect(badDaily.success).toBe(false);
      expect(badDaily.error).toContain('HH:MM');

      const badWeekly = await registry.execute(
        'create_reminder',
        { title: 'Bad', schedule_type: 'weekly', schedule_data: 'Funday 10:00' },
        mockContext
      );
      expect(badWeekly.success).toBe(false);
      expect(badWeekly.error).toContain('Monday 10:00');

      const badOneTime = await registry.execute(
        'create_reminder',
        { title: 'Bad', schedule_type: 'one_time', schedule_data: 'not-a-date' },
        mockContext
      );
      expect(badOneTime.success).toBe(false);
      expect(badOneTime.error).toContain('ISO 8601');

      expect(storedReminders).toHaveLength(0);
    });
  });

  describe('timer tools', () => {
    it('reports default 25-minute duration when duration_minutes is omitted', async () => {
      const res = await registry.execute('start_timer', { label: 'Focus' }, mockContext);
      expect(res.success).toBe(true);
      expect((res.result as any).duration_minutes).toBe(25);
      expect((res.result as any).message).toContain('25 minutes');
      expect(mockContext.timerEngine.createTimer).toHaveBeenCalledWith({
        label: 'Focus',
        duration_ms: 25 * 60 * 1000,
        type: 'countdown',
      });
    });

    it('starts a Pomodoro session using accurate PomodoroState shape', async () => {
      const res = await registry.execute(
        'start_timer',
        { label: 'Pomodoro', is_pomodoro: true },
        mockContext
      );
      expect(res.success).toBe(true);
      expect((res.result as any).mode).toBe('pomodoro');
      expect((res.result as any).remaining_seconds).toBe(1500);
      expect(mockContext.timerEngine.startPomodoro).toHaveBeenCalledWith('focus');
    });

    it('pauses and cancels countdown timers and supports explicit timer id', async () => {
      const pauseRes = await registry.execute('stop_timer', { action: 'pause' }, mockContext);
      expect(pauseRes.success).toBe(true);
      expect(mockContext.timerEngine.pauseTimer).toHaveBeenCalledWith('timer-1');

      const cancelByIdRes = await registry.execute(
        'stop_timer',
        { id: 'timer-1', action: 'cancel' },
        mockContext
      );
      expect(cancelByIdRes.success).toBe(true);
      expect(mockContext.timerEngine.cancelTimer).toHaveBeenCalledWith('timer-1');

      const missingRes = await registry.execute(
        'stop_timer',
        { id: 'nonexistent', action: 'cancel' },
        mockContext
      );
      expect(missingRes.success).toBe(true);
      expect((missingRes.result as any).success).toBe(false);
      expect((missingRes.result as any).message).toContain('not found');
    });

    it('pauses and cancels an active Pomodoro session', async () => {
      (mockContext.timerEngine.getPomodoroState as any).mockReturnValue({
        activeTimer: { id: 'pomo-1', label: 'Pomodoro Focus', type: 'pomodoro', state: 'running', remaining_ms: 1200000 },
        phase: 'focus',
        completedCycles: 1,
      });

      const pauseRes = await registry.execute('stop_timer', { action: 'pause' }, mockContext);
      expect(pauseRes.success).toBe(true);
      expect(mockContext.timerEngine.pausePomodoro).toHaveBeenCalled();

      const cancelRes = await registry.execute('stop_timer', { action: 'cancel' }, mockContext);
      expect(cancelRes.success).toBe(true);
      expect(mockContext.timerEngine.resetPomodoro).toHaveBeenCalled();
    });
  });

  it('executes get_current_time, get_battery_status, and get_today_summary safely', async () => {
    const timeRes = await registry.execute('get_current_time', {}, mockContext);
    expect(timeRes.success).toBe(true);
    expect((timeRes.result as any).iso).toBeDefined();

    const batRes = await registry.execute('get_battery_status', {}, mockContext);
    expect(batRes.success).toBe(true);
    expect((batRes.result as any).battery_percentage).toBe(85);

    const summaryRes = await registry.execute('get_today_summary', {}, mockContext);
    expect(summaryRes.success).toBe(true);
    expect((summaryRes.result as any).pet.character).toBe('Poyo');
  });

  it('converts registered tools into Ollama function-tool format', () => {
    const ollamaTools = registry.getOllamaToolDeclarations();
    expect(ollamaTools).toHaveLength(10);
    const createReminderTool = ollamaTools.find((t) => t.function.name === 'create_reminder');
    expect(createReminderTool).toBeDefined();
    expect(createReminderTool?.type).toBe('function');
    expect(createReminderTool?.function.parameters.type).toBe('object');
    expect(createReminderTool?.function.parameters.required).toEqual([
      'title',
      'schedule_type',
      'schedule_data',
    ]);
  });
});
