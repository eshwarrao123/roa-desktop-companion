import React, { useEffect, useState, useCallback, useRef } from 'react';
import { PetMood, PetPosition, CharacterManifest } from '@shared/types/pet';
import { AppSettings } from '@shared/types/settings';
import { FocusTabContent } from './components/focus';
import { AITabContent } from './components/ai/AITabContent';
import { HomeTabContent } from './components/home';
import { RemindersTabContent } from './components/reminders';
import { SettingsTabContent } from './components/settings';
import {
  AIProviderId,
  AIProviderStatus,
  AICredentialStatus,
  AIServiceStatus,
  AIStatusInfo,
  OllamaCapabilityState,
  OllamaInspectionResult,
  OllamaModelInfo,
} from '@shared/types/ai';
import {
  FeedbackTone,
  getSaveCredentialFeedback,
  getTestConnectionFeedback,
} from './components/settings/aiStatusHelpers';
import { DashboardShell } from './layout/DashboardShell';
import { TimerToast } from './components/ui/TimerToast';
import { ReminderToast } from './components/ui/ReminderToast';

export const DashboardApp: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'overview' | 'reminders' | 'timers' | 'ai' | 'settings'>('overview');
  const [character, setCharacter] = useState<CharacterManifest | null>(null);
  const [characters, setCharacters] = useState<CharacterManifest[]>([]);
  const [mood, setMood] = useState<PetMood>('idle');
  const [position, setPosition] = useState<PetPosition>({ x: 0, y: 0 });
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [petVisible, setPetVisible] = useState(true);
  const [clickThrough, setClickThrough] = useState(false);
  const [startWithWindows, setStartWithWindows] = useState(false);
  const [lowBatteryNotif, setLowBatteryNotif] = useState(true);
  const [lowBatteryThreshold, setLowBatteryThreshold] = useState(20);
  const [idleReaction, setIdleReaction] = useState(false);
  const [idleThresholdSeconds, setIdleThresholdSeconds] = useState(300);
  const [shortcutRegistered, setShortcutRegistered] = useState(true);
  const [appVersion, setAppVersion] = useState('0.1.0');

  // AI Settings state
  const isElectron = typeof window !== 'undefined' && Boolean(window.roa);
  const [aiProvider, setAiProvider] = useState<AIProviderId>('disabled');
  const [aiMaskedKey, setAiMaskedKey] = useState('');
  const [aiStatus, setAiStatus] = useState<AIProviderStatus>('not_configured');
  const [aiCredentialStatus, setAiCredentialStatus] = useState<AICredentialStatus>('not_configured');
  const [aiServiceStatus, setAiServiceStatus] = useState<AIServiceStatus>('unknown');
  const [aiLastErrorCategory, setAiLastErrorCategory] = useState<string | undefined>(undefined);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiSwitching, setAiSwitching] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<string | null>(null);
  const [aiFeedbackTone, setAiFeedbackTone] = useState<FeedbackTone>('neutral');
  const [ollamaModel, setOllamaModel] = useState('');
  const [ollamaModels, setOllamaModels] = useState<OllamaModelInfo[]>([]);
  const [ollamaCapability, setOllamaCapability] = useState<OllamaCapabilityState | undefined>(undefined);
  const [ollamaInspection, setOllamaInspection] = useState<OllamaInspectionResult | null>(null);
  const [ollamaLoading, setOllamaLoading] = useState(false);
  const [ollamaSelecting, setOllamaSelecting] = useState(false);

  const aiProviderRef = useRef<AIProviderId>('disabled');
  const ollamaModelRef = useRef('');
  const ollamaRefreshInFlightRef = useRef(false);

  const applyAiStatusInfo = useCallback((info: AIStatusInfo) => {
    aiProviderRef.current = info.provider;
    setAiProvider(info.provider);
    setAiMaskedKey(info.maskedKey || '');
    setAiStatus(info.status);
    setAiCredentialStatus(info.credentialStatus ?? 'not_configured');
    setAiServiceStatus(info.serviceStatus ?? 'unknown');
    setAiLastErrorCategory(info.lastErrorCategory);
    if (info.ollamaModel !== undefined) {
      ollamaModelRef.current = info.ollamaModel;
      setOllamaModel(info.ollamaModel);
    }
    setOllamaCapability(info.ollamaCapability);
  }, []);

  const refreshOllamaRuntime = useCallback(async (modelOverride?: string) => {
    if (!window.roa?.ai?.inspectOllama || ollamaRefreshInFlightRef.current) return;
    ollamaRefreshInFlightRef.current = true;
    setOllamaLoading(true);
    try {
      const inspection = await window.roa.ai.inspectOllama(modelOverride);
      setOllamaInspection(inspection);
      setOllamaModels(inspection.models);
      if (inspection.reachable && inspection.selectedModelInstalled) {
        setOllamaCapability(inspection.selectedModelToolSupport);
      } else {
        setOllamaCapability(undefined);
      }
      const latestStatus = await window.roa.ai.getStatus?.();
      if (latestStatus) {
        applyAiStatusInfo(latestStatus);
      }
    } catch (err: any) {
      setOllamaInspection(null);
      setAiFeedbackTone('error');
      setAiFeedback(err?.message || 'Unable to inspect local Ollama server.');
    } finally {
      ollamaRefreshInFlightRef.current = false;
      setOllamaLoading(false);
    }
  }, [applyAiStatusInfo]);

  useEffect(() => {
    // Load initial data via typed IPC
    if (window.roa) {
      window.roa.character.getActive().then(setCharacter).catch(console.error);
      window.roa.character.list().then(setCharacters).catch(console.error);
      window.roa.settings.getAll().then((settings: AppSettings) => {
        setMood(settings['pet.currentMood']);
        setPosition(settings['pet.position']);
        setAlwaysOnTop(settings['pet.alwaysOnTop']);
        setPetVisible(settings['pet.visible']);
        setClickThrough(settings['pet.clickThrough']);
        setStartWithWindows(settings['app.startWithWindows']);
        setLowBatteryNotif(settings['system.lowBatteryNotification']);
        setLowBatteryThreshold(settings['system.lowBatteryThreshold']);
        setIdleReaction(settings['system.idleReaction']);
        setIdleThresholdSeconds(settings['system.idleThresholdSeconds']);
        if (settings['ai.ollamaModel'] !== undefined) {
          ollamaModelRef.current = settings['ai.ollamaModel'];
          setOllamaModel(settings['ai.ollamaModel']);
        }
      }).catch(console.error);

      window.roa.system.getStartupStatus().then(setStartWithWindows).catch(console.error);
      window.roa.shortcuts.getStatus().then((status) => {
        setShortcutRegistered(status.registered);
      }).catch(console.error);

      window.roa.app.getVersion().then(setAppVersion).catch(console.error);

      window.roa.ai?.getStatus?.().then((info) => {
        applyAiStatusInfo(info);
        if (info.provider === 'ollama') {
          void refreshOllamaRuntime();
        }
      }).catch(console.error);

      // Listen for AI service status push updates (e.g. after a chat error or provider switch)
      const unsubAiStatus = window.roa.ai?.onStatusChanged?.((info) => {
        applyAiStatusInfo(info);
      });

      // Synchronize AI provider/model changes pushed via settings broadcast (M18)
      const unsubSettings = window.roa.settings?.onChanged?.((changes) => {
        const providerChanged =
          changes['ai.provider'] !== undefined && changes['ai.provider'] !== aiProviderRef.current;
        const modelChanged =
          changes['ai.ollamaModel'] !== undefined &&
          changes['ai.ollamaModel'] !== ollamaModelRef.current;

        if (providerChanged || modelChanged) {
          window.roa.ai?.getStatus?.().then((info) => {
            applyAiStatusInfo(info);
            if (providerChanged && info.provider === 'ollama') {
              void refreshOllamaRuntime();
            }
          }).catch(console.error);
        }
      });

      // Listen for mood changes
      const unsubscribeMood = window.roa.pet.onMoodChanged((newMood) => {
        setMood(newMood);
      });

      // Listen for character changes
      const unsubscribeChar = window.roa.character.onChanged((newChar) => {
        setCharacter(newChar);
      });

      // Poll position when dashboard is open (every 1s)
      const posInterval = setInterval(() => {
        window.roa.pet.getPosition().then(setPosition).catch(() => {});
      }, 1000);

      return () => {
        unsubAiStatus?.();
        unsubSettings?.();
        unsubscribeMood();
        unsubscribeChar();
        clearInterval(posInterval);
      };
    }
    return undefined;
  }, [applyAiStatusInfo, refreshOllamaRuntime]);

  const handleSelectCharacter = (id: string) => {
    window.roa?.character?.setActive?.(id).catch(console.error);
  };

  const handleMoodChange = (newMood: PetMood) => {
    setMood(newMood);
    window.roa?.pet?.setMood?.(newMood);
  };

  const handleToggleAlwaysOnTop = () => {
    const nextVal = !alwaysOnTop;
    setAlwaysOnTop(nextVal);
    window.roa?.pet?.setAlwaysOnTop?.(nextVal);
  };

  const handleTogglePetVisible = () => {
    const nextVal = !petVisible;
    setPetVisible(nextVal);
    if (nextVal) {
      window.roa?.app?.showPet?.();
    } else {
      window.roa?.app?.hidePet?.();
    }
  };

  const handleResetPosition = () => {
    window.roa?.app?.resetPetPosition?.();
    setTimeout(() => {
      window.roa?.pet?.getPosition?.().then(setPosition);
    }, 100);
  };

  const handleToggleClickThrough = () => {
    const nextVal = !clickThrough;
    setClickThrough(nextVal);
    window.roa?.pet?.setClickThrough?.(nextVal);
  };

  const handleToggleStartWithWindows = () => {
    const nextVal = !startWithWindows;
    setStartWithWindows(nextVal);
    window.roa?.system?.setStartupEnabled?.(nextVal).then(setStartWithWindows).catch(console.error);
  };

  const handleToggleLowBatteryNotif = () => {
    const nextVal = !lowBatteryNotif;
    setLowBatteryNotif(nextVal);
    window.roa?.settings?.set?.('system.lowBatteryNotification', nextVal);
  };

  const handleLowBatteryThresholdChange = (val: number) => {
    setLowBatteryThreshold(val);
    window.roa?.settings?.set?.('system.lowBatteryThreshold', val);
  };

  const handleToggleIdleReaction = () => {
    const nextVal = !idleReaction;
    setIdleReaction(nextVal);
    window.roa?.settings?.set?.('system.idleReaction', nextVal);
  };

  const handleIdleThresholdChange = (val: number) => {
    setIdleThresholdSeconds(val);
    window.roa?.settings?.set?.('system.idleThresholdSeconds', val);
  };

  const handleSelectAiProvider = async (nextProvider: AIProviderId) => {
    if (!window.roa?.ai?.setProvider || aiSwitching || nextProvider === aiProviderRef.current) {
      return;
    }
    const previousProvider = aiProviderRef.current;
    aiProviderRef.current = nextProvider;
    setAiSwitching(true);
    setAiFeedback(null);
    try {
      const updated = await window.roa.ai.setProvider(nextProvider);
      applyAiStatusInfo(updated);
      if (nextProvider === 'ollama') {
        void refreshOllamaRuntime();
      }
    } catch (err: any) {
      aiProviderRef.current = previousProvider;
      setAiFeedbackTone('error');
      setAiFeedback(`Failed to switch AI provider: ${err?.message || 'Unknown error'}`);
    } finally {
      setAiSwitching(false);
    }
  };

  const handleSelectOllamaModel = async (model: string) => {
    if (!window.roa?.ai?.selectOllamaModel || ollamaSelecting || !model.trim()) return;
    const previousModel = ollamaModelRef.current;
    ollamaModelRef.current = model;
    setOllamaSelecting(true);
    setAiFeedback(null);
    try {
      const updated = await window.roa.ai.selectOllamaModel(model);
      applyAiStatusInfo(updated);
      const inspection = await window.roa.ai.inspectOllama?.(model);
      if (inspection) {
        setOllamaInspection(inspection);
        setOllamaModels(inspection.models);
      }
      setAiFeedbackTone('success');
      setAiFeedback(`Selected Ollama model "${model}".`);
    } catch (err: any) {
      ollamaModelRef.current = previousModel;
      setAiFeedbackTone('error');
      setAiFeedback(err?.message || 'Unable to select the requested Ollama model.');
    } finally {
      setOllamaSelecting(false);
    }
  };

  const handleTestAiConnection = async (testKey?: string) => {
    if (aiTesting) return;
    setAiTesting(true);
    setAiFeedback(null);
    try {
      if (!window.roa?.ai) {
        setAiFeedbackTone('error');
        setAiFeedback('AI service is only available inside the ROA desktop application.');
        setAiStatus('not_configured');
        return;
      }
      const res = await window.roa.ai.testConnection(testKey);
      const feedback = getTestConnectionFeedback(aiProviderRef.current, res);
      setAiFeedbackTone(feedback.tone);
      setAiFeedback(feedback.message);

      const latest = await window.roa.ai.getStatus?.();
      if (latest) {
        applyAiStatusInfo(latest);
      }
      if (aiProviderRef.current === 'ollama' && window.roa.ai.inspectOllama) {
        const inspection = await window.roa.ai.inspectOllama();
        setOllamaInspection(inspection);
        setOllamaModels(inspection.models);
      }
    } catch (err: any) {
      setAiFeedbackTone('error');
      setAiFeedback(`Connection failed: ${err?.message || 'Unknown error'}`);
      setAiStatus('error');
    } finally {
      setAiTesting(false);
    }
  };

  const handleSaveAiCredential = async (key: string) => {
    if (!key.trim() || aiTesting) return;
    if (!window.roa?.ai) {
      setAiFeedbackTone('error');
      setAiFeedback('Cannot save credentials outside the ROA desktop application.');
      return;
    }
    setAiTesting(true);
    setAiFeedback(null);
    try {
      const verified = await window.roa.ai.saveCredential(key);
      const info = await window.roa.ai.getStatus();
      if (info) {
        applyAiStatusInfo(info);
      }
      const feedback = getSaveCredentialFeedback(verified, info ?? null);
      setAiFeedbackTone(feedback.tone);
      setAiFeedback(feedback.message);
    } catch (err: any) {
      setAiFeedbackTone('error');
      setAiFeedback(`Save failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setAiTesting(false);
    }
  };

  const handleRemoveAiCredential = async () => {
    if (!window.roa?.ai || aiTesting || aiSwitching) return;
    await window.roa.ai.removeCredential();
    const info = await window.roa.ai.getStatus?.();
    if (info) {
      applyAiStatusInfo(info);
    } else {
      aiProviderRef.current = 'disabled';
      setAiProvider('disabled');
      setAiMaskedKey('');
      setAiStatus('not_configured');
      setAiCredentialStatus('not_configured');
      setAiServiceStatus('unknown');
    }
    setAiFeedbackTone('neutral');
    setAiFeedback('Gemini API key removed.');
  };


  return (
    <>
      <TimerToast />
      <ReminderToast />
      <DashboardShell activeTab={activeTab} onTabChange={setActiveTab}>
        {activeTab === 'overview' && (
          <HomeTabContent
            onNavigateToFocus={() => setActiveTab('timers')}
            onNavigateToReminders={() => setActiveTab('reminders')}
            onNavigateToAI={() => setActiveTab('ai')}
          />
        )}

        {/* Phase 6: Full Local Reminders Interface */}
        {activeTab === 'reminders' && (
          <RemindersTabContent />
        )}

        {/* Phase 4: Full Local Timers & Pomodoro Interface */}
        {activeTab === 'timers' && (
          <FocusTabContent />
        )}

        {/* Phase 5: Full Local AI Assistant Interface */}
        {activeTab === 'ai' && (
          <AITabContent onNavigateToSettings={() => setActiveTab('settings')} />
        )}

        {/* Phase 7: Settings Interface */}
        {activeTab === 'settings' && (
          <SettingsTabContent
            character={character}
            characters={characters}
            mood={mood}
            alwaysOnTop={alwaysOnTop}
            petVisible={petVisible}
            clickThrough={clickThrough}
            startWithWindows={startWithWindows}
            shortcutRegistered={shortcutRegistered}
            lowBatteryNotif={lowBatteryNotif}
            lowBatteryThreshold={lowBatteryThreshold}
            isElectron={isElectron}
            aiProvider={aiProvider}
            aiMaskedKey={aiMaskedKey}
            aiStatus={aiStatus}
            aiCredentialStatus={aiCredentialStatus}
            aiServiceStatus={aiServiceStatus}
            aiLastErrorCategory={aiLastErrorCategory}
            aiTesting={aiTesting}
            aiSwitching={aiSwitching}
            aiFeedback={aiFeedback}
            aiFeedbackTone={aiFeedbackTone}
            ollamaModel={ollamaModel}
            ollamaModels={ollamaModels}
            ollamaCapability={ollamaCapability}
            ollamaInspection={ollamaInspection}
            ollamaLoading={ollamaLoading}
            ollamaSelecting={ollamaSelecting}
            onSelectCharacter={handleSelectCharacter}
            onMoodChange={handleMoodChange}
            onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
            onTogglePetVisible={handleTogglePetVisible}
            onToggleClickThrough={handleToggleClickThrough}
            onResetPosition={handleResetPosition}
            onToggleStartWithWindows={handleToggleStartWithWindows}
            onToggleLowBatteryNotif={handleToggleLowBatteryNotif}
            onLowBatteryThresholdChange={handleLowBatteryThresholdChange}
            onSelectAiProvider={handleSelectAiProvider}
            onTestAiConnection={handleTestAiConnection}
            onSaveAiCredential={handleSaveAiCredential}
            onRemoveAiCredential={handleRemoveAiCredential}
            onRefreshOllama={refreshOllamaRuntime}
            onSelectOllamaModel={handleSelectOllamaModel}
          />
        )}
      </DashboardShell>
    </>
  );
};
