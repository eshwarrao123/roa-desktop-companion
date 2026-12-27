import React, { useState, useRef } from 'react';
import {
  AIProviderId,
  AICredentialStatus,
  AIServiceStatus,
  OllamaCapabilityState,
  OllamaInspectionResult,
  OllamaModelInfo,
} from '@shared/types/ai';
import { SectionLabel } from '../ui/SectionLabel';
import { Divider } from '../ui/Divider';
import { Button } from '../ui/Button';
import { StatusPip } from '../ui/StatusPip';
import { SettingsRow } from './SettingsRow';
import {
  FeedbackTone,
  GEMINI_MODEL_DISPLAY_NAME,
  formatOllamaModelOption,
  getGeminiCredentialPresentation,
  getGeminiServicePresentation,
  getOllamaCapabilityPresentation,
  getOllamaRuntimeUIState,
} from './aiStatusHelpers';
import { Check, Eye, EyeOff, Loader2, RefreshCw } from 'lucide-react';

export interface AISettingsProps {
  isElectron: boolean;
  aiProvider: AIProviderId;
  aiMaskedKey: string;
  aiCredentialStatus: AICredentialStatus;
  aiServiceStatus: AIServiceStatus;
  aiLastErrorCategory?: string;
  aiTesting: boolean;
  aiSwitching: boolean;
  aiFeedback: string | null;
  aiFeedbackTone?: FeedbackTone;
  ollamaModel: string;
  ollamaModels: OllamaModelInfo[];
  ollamaCapability?: OllamaCapabilityState;
  ollamaInspection: OllamaInspectionResult | null;
  ollamaLoading: boolean;
  ollamaSelecting: boolean;
  onSelectProvider: (provider: AIProviderId) => void;
  onTestConnection: (testKey?: string) => void;
  onSaveCredential: (key: string) => void;
  onRemoveCredential: () => void;
  onRefreshOllama: () => void;
  onSelectOllamaModel: (model: string) => void;
}

const PROVIDER_OPTIONS: Array<{
  id: AIProviderId;
  name: string;
  description: string;
}> = [
  {
    id: 'gemini',
    name: 'Gemini',
    description: 'Cloud AI · Gemini 4 Hydrogen',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    description: 'Local AI · Runs on this device',
  },
  {
    id: 'disabled',
    name: 'Disabled',
    description: 'AI off · Local tools only',
  },
];

function getFeedbackClasses(tone: FeedbackTone): string {
  switch (tone) {
    case 'success':
      return 'bg-roa-raised border-roa-sage text-roa-sage';
    case 'warning':
    case 'error':
      return 'bg-roa-raised border-roa-clay text-roa-clay';
    default:
      return 'bg-roa-raised border-roa-border text-roa-text-secondary';
  }
}

export const AISettings: React.FC<AISettingsProps> = ({
  isElectron,
  aiProvider,
  aiMaskedKey,
  aiCredentialStatus,
  aiServiceStatus,
  aiLastErrorCategory,
  aiTesting,
  aiSwitching,
  aiFeedback,
  aiFeedbackTone = 'neutral',
  ollamaModel,
  ollamaModels,
  ollamaCapability,
  ollamaInspection,
  ollamaLoading,
  ollamaSelecting,
  onSelectProvider,
  onTestConnection,
  onSaveCredential,
  onRemoveCredential,
  onRefreshOllama,
  onSelectOllamaModel,
}) => {
  const [isEditingKey, setIsEditingKey] = useState(false);
  const [inputKey, setInputKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleSave = () => {
    if (inputKey.trim() && !aiTesting && !aiSwitching) {
      onSaveCredential(inputKey);
      setInputKey('');
      setIsEditingKey(false);
      setShowKey(false);
    }
  };

  const handleTest = () => {
    if (!aiTesting && !aiSwitching) {
      onTestConnection(inputKey || undefined);
    }
  };

  const handleCancel = () => {
    setIsEditingKey(false);
    setInputKey('');
    setShowKey(false);
  };

  const handleProviderKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!isElectron || aiSwitching) return;
    let targetIndex = index;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      targetIndex = (index + 1) % PROVIDER_OPTIONS.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      targetIndex = (index - 1 + PROVIDER_OPTIONS.length) % PROVIDER_OPTIONS.length;
    } else {
      return;
    }
    const nextProvider = PROVIDER_OPTIONS[targetIndex];
    optionRefs.current[targetIndex]?.focus();
    if (nextProvider.id !== aiProvider) {
      onSelectProvider(nextProvider.id);
    }
  };

  const geminiCred = getGeminiCredentialPresentation(aiCredentialStatus);
  const geminiService = getGeminiServicePresentation(aiServiceStatus, aiCredentialStatus, aiTesting);

  const ollamaRuntime = getOllamaRuntimeUIState({
    inspection: ollamaInspection,
    selectedModel: ollamaModel,
    isLoading: ollamaLoading,
    isTesting: aiTesting && aiProvider === 'ollama',
    serviceStatus: aiServiceStatus,
    lastErrorCategory: aiLastErrorCategory,
  });

  const matchedOllamaModel = ollamaModels.find(
    (m) => m.name === ollamaModel || m.model === ollamaModel
  );
  const isSelectedModelMissing =
    Boolean(ollamaModel) &&
    Boolean(ollamaInspection?.reachable) &&
    ollamaInspection!.models.length > 0 &&
    !matchedOllamaModel;

  const effectiveOllamaCapability: OllamaCapabilityState | undefined =
    matchedOllamaModel?.toolSupport ??
    (ollamaInspection?.selectedModel === ollamaModel && ollamaInspection?.selectedModelInstalled
      ? ollamaInspection.selectedModelToolSupport
      : ollamaCapability);

  const ollamaCapPresentation = getOllamaCapabilityPresentation(
    effectiveOllamaCapability,
    matchedOllamaModel?.isEmbeddingOnly ||
      (ollamaInspection?.selectedModel === ollamaModel &&
        ollamaInspection?.selectedModelChatCapable === false)
  );

  const isBusy = aiTesting || aiSwitching || ollamaLoading || ollamaSelecting;

  return (
    <div className="space-y-6">
      <SectionLabel>AI ASSISTANT</SectionLabel>

      {/* Three-way Provider Selector */}
      <div className="space-y-3">
        <div className="text-sm font-medium text-roa-text-primary">
          AI provider
        </div>
        <div
          role="radiogroup"
          aria-label="AI provider"
          className="grid grid-cols-1 sm:grid-cols-3 gap-3"
        >
          {PROVIDER_OPTIONS.map((option, index) => {
            const isSelected = aiProvider === option.id;
            return (
              <button
                key={option.id}
                ref={(el) => {
                  optionRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                disabled={!isElectron || aiSwitching}
                onClick={() => {
                  if (!isSelected && !aiSwitching) {
                    onSelectProvider(option.id);
                  }
                }}
                onKeyDown={(e) => handleProviderKeyDown(e, index)}
                className={`p-3 rounded-roa border text-left transition-colors focus:outline-none focus:ring-2 focus:ring-roa-sage focus:ring-offset-2 focus:ring-offset-roa-canvas disabled:opacity-60 disabled:cursor-not-allowed ${
                  isSelected
                    ? 'border-roa-sage bg-roa-raised'
                    : 'border-roa-border bg-roa-surface hover:border-roa-sage/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-roa-text-primary">
                    {option.name}
                  </span>
                  {isSelected && (
                    <Check className="w-3.5 h-3.5 text-roa-sage shrink-0" aria-hidden="true" />
                  )}
                </div>
                <p className="text-xs text-roa-text-muted mt-1">
                  {option.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      <Divider />

      {/* Gemini 4 Hydrogen Configuration */}
      {aiProvider === 'gemini' && (
        <div className="space-y-6">
          <SettingsRow
            label="Model"
            description="Cloud AI powered by Google Gemini using your own API key"
          >
            <span className="px-2.5 py-1 text-xs font-medium bg-roa-raised border border-roa-border rounded-roa text-roa-text-primary">
              {GEMINI_MODEL_DISPLAY_NAME}
            </span>
          </SettingsRow>

          <Divider />

          {/* API Key Configuration */}
          <div className="space-y-4">
            <div>
              <label
                htmlFor="gemini-api-key-input"
                className="text-sm font-medium text-roa-text-primary mb-1 block"
              >
                API key
              </label>
              <div className="text-xs text-roa-text-muted">
                {aiMaskedKey
                  ? 'Your key is stored securely on this device'
                  : 'Get your API key from Google AI Studio'}
              </div>
            </div>

            {aiMaskedKey && !isEditingKey ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 min-w-[180px] px-3 py-2 text-xs font-mono bg-roa-raised border border-roa-border rounded-roa text-roa-text-muted">
                  {aiMaskedKey}
                </code>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isElectron || isBusy}
                  onClick={() => setIsEditingKey(true)}
                >
                  Change
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isElectron || isBusy}
                  onClick={onRemoveCredential}
                  className="text-roa-text-muted hover:text-roa-clay"
                >
                  Remove
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="relative">
                  <input
                    id="gemini-api-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={inputKey}
                    onChange={(e) => setInputKey(e.target.value)}
                    placeholder="AIzaSy..."
                    disabled={!isElectron || isBusy}
                    autoComplete="off"
                    className="w-full px-3 py-2 pr-10 text-sm font-mono bg-roa-raised border border-roa-border rounded-roa text-roa-text-primary placeholder:text-roa-text-muted focus:outline-none focus:border-roa-sage focus:ring-1 focus:ring-roa-sage disabled:opacity-50"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowKey(!showKey)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-roa-text-muted hover:text-roa-text-secondary focus:outline-none focus:ring-1 focus:ring-roa-sage rounded-roa-sm"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleTest}
                    disabled={isBusy || !isElectron}
                  >
                    {aiTesting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                        Testing...
                      </>
                    ) : (
                      'Test Connection'
                    )}
                  </Button>
                  {inputKey.trim() && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleSave}
                      disabled={isBusy || !isElectron}
                    >
                      Save Key
                    </Button>
                  )}
                  {isEditingKey && (
                    <Button
                      variant="quiet"
                      size="sm"
                      onClick={handleCancel}
                      disabled={isBusy}
                      className="text-roa-text-muted"
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>

          <Divider />

          {/* Gemini Connection Status */}
          <div className="space-y-4">
            <div className="text-sm font-medium text-roa-text-primary">
              Connection status
            </div>
            <div className="space-y-3" aria-live="polite">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-roa-text-secondary">API key</span>
                <StatusPip color={geminiCred.color} label={geminiCred.label} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-roa-text-secondary">Service</span>
                <StatusPip color={geminiService.color} label={geminiService.label} />
              </div>
            </div>

            {aiMaskedKey && !isEditingKey && (
              <div className="pt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onTestConnection()}
                  disabled={isBusy || !isElectron}
                >
                  {aiTesting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                      Testing...
                    </>
                  ) : (
                    'Test Connection'
                  )}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Ollama Local Runtime Configuration */}
      {aiProvider === 'ollama' && (
        <div className="space-y-6">
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="text-sm font-medium text-roa-text-primary">
                  Local Ollama server
                </div>
                <div className="text-xs text-roa-text-muted mt-0.5">
                  Runs locally on this device · No API key required · http://localhost:11434
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={onRefreshOllama}
                disabled={!isElectron || isBusy}
                aria-label="Refresh Ollama models"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1.5 ${ollamaLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {ollamaLoading ? 'Checking...' : 'Refresh'}
              </Button>
            </div>

            <div className="space-y-3" aria-live="polite">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-roa-text-secondary">Server status</span>
                <StatusPip color={ollamaRuntime.color} label={ollamaRuntime.label} />
              </div>

              {ollamaInspection?.reachable && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-roa-text-secondary">Installed models</span>
                  <span className="text-secondary text-roa-text-secondary">
                    {ollamaModels.length} installed
                  </span>
                </div>
              )}

              {ollamaModel && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-roa-text-secondary">Selected model</span>
                  <span className="text-xs font-mono text-roa-text-primary">
                    {ollamaModel}
                  </span>
                </div>
              )}

              {ollamaModel && !isSelectedModelMissing && (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm text-roa-text-secondary">Tool calling</span>
                  <StatusPip
                    color={ollamaCapPresentation.color}
                    label={ollamaCapPresentation.label}
                  />
                </div>
              )}
            </div>

            {ollamaRuntime.detail && (
              <div className="text-xs p-3 rounded-roa border bg-roa-raised border-roa-border text-roa-text-secondary">
                {ollamaRuntime.detail}
              </div>
            )}

            {/* Empty model list guidance (no auto-download) */}
            {ollamaInspection?.reachable && ollamaModels.length === 0 && (
              <div className="text-xs p-3 rounded-roa border bg-roa-raised border-roa-clay text-roa-text-secondary space-y-2">
                <p className="text-roa-clay font-medium">
                  No local models are installed in Ollama yet.
                </p>
                <p>
                  ROA does not download models automatically. Install a lightweight model from your terminal, then click Refresh:
                </p>
                <code className="block px-2.5 py-1.5 bg-roa-canvas border border-roa-border rounded-roa-sm font-mono text-roa-text-primary">
                  ollama pull qwen3:1.7b
                </code>
              </div>
            )}

            {/* Offline / Error retry action */}
            {ollamaInspection &&
              (!ollamaInspection.reachable || ollamaInspection.errorCode === 'error') &&
              !isSelectedModelMissing && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onRefreshOllama}
                    disabled={!isElectron || isBusy}
                  >
                    Retry
                  </Button>
                  <span className="text-xs text-roa-text-muted">
                    Reminders, timers, and Pomodoro continue working offline.
                  </span>
                </div>
              )}
          </div>

          <Divider />

          {/* Model selector */}
          <div className="space-y-3">
            <label
              htmlFor="ollama-model-select"
              className="text-sm font-medium text-roa-text-primary block"
            >
              Local model
            </label>

            <select
              id="ollama-model-select"
              value={ollamaModel}
              onChange={(e) => {
                const value = e.target.value;
                if (value && value !== ollamaModel) {
                  onSelectOllamaModel(value);
                }
              }}
              disabled={!isElectron || isBusy || ollamaModels.length === 0}
              className="w-full px-3 py-2.5 text-sm bg-roa-raised border border-roa-border rounded-roa text-roa-text-primary focus:outline-none focus:border-roa-sage focus:ring-1 focus:ring-roa-sage disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {!ollamaModel && (
                <option value="" disabled>
                  {ollamaModels.length > 0
                    ? 'Select an installed model...'
                    : 'No installed models found'}
                </option>
              )}
              {isSelectedModelMissing && ollamaModel && (
                <option value={ollamaModel} disabled>
                  {`${ollamaModel} (missing — not installed)`}
                </option>
              )}
              {ollamaModels.map((model) => (
                <option
                  key={model.name}
                  value={model.name}
                  disabled={Boolean(model.isEmbeddingOnly || model.chatCapable === false)}
                >
                  {formatOllamaModelOption(model)}
                </option>
              ))}
            </select>

            {ollamaModel && !isSelectedModelMissing && ollamaCapPresentation.description && (
              <p className="text-xs text-roa-text-muted">
                {ollamaCapPresentation.description}
              </p>
            )}

            <div className="pt-1 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onTestConnection()}
                disabled={!isElectron || isBusy}
              >
                {aiTesting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                    Testing...
                  </>
                ) : (
                  'Test Connection'
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Disabled Provider Panel */}
      {aiProvider === 'disabled' && (
        <div className="p-4 rounded-roa bg-roa-raised border border-roa-border space-y-1.5">
          <div className="text-sm font-medium text-roa-text-primary">
            AI assistance is disabled
          </div>
          <p className="text-xs text-roa-text-muted">
            Reminders, timers, Pomodoro, and all other local productivity features continue working normally offline. Saved Gemini credentials, Ollama model preferences, and conversation history are preserved.
          </p>
        </div>
      )}

      {/* Feedback Banner */}
      {aiFeedback && (
        <div
          role="status"
          aria-live="polite"
          className={`text-xs p-3 rounded-roa border ${getFeedbackClasses(aiFeedbackTone)}`}
        >
          {aiFeedback}
        </div>
      )}
    </div>
  );
};
