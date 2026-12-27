import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AISettings, AISettingsProps } from '../../src/renderer/src/dashboard/components/settings/AISettings';
import {
  GEMINI_MODEL_DISPLAY_NAME,
  formatOllamaModelOption,
  getActiveAIReadySummary,
  getGeminiCredentialPresentation,
  getGeminiServicePresentation,
  getOllamaCapabilityPresentation,
  getOllamaRuntimeUIState,
  getSaveCredentialFeedback,
  getTestConnectionFeedback,
} from '../../src/renderer/src/dashboard/components/settings/aiStatusHelpers';
import { OllamaInspectionResult, OllamaModelInfo } from '@shared/types/ai';

const SAMPLE_MODELS: OllamaModelInfo[] = [
  {
    name: 'qwen3:8b',
    model: 'qwen3:8b',
    parameterSize: '8.0B',
    quantizationLevel: 'Q4_K_M',
    toolSupport: 'supported',
    chatCapable: true,
    isEmbeddingOnly: false,
  },
  {
    name: 'gemma2:2b',
    model: 'gemma2:2b',
    parameterSize: '2.6B',
    quantizationLevel: 'Q4_0',
    toolSupport: 'unsupported',
    chatCapable: true,
    isEmbeddingOnly: false,
  },
  {
    name: 'legacy-llama:7b',
    model: 'legacy-llama:7b',
    toolSupport: 'unknown',
    chatCapable: 'unknown',
    isEmbeddingOnly: false,
  },
  {
    name: 'nomic-embed-text:latest',
    model: 'nomic-embed-text:latest',
    toolSupport: 'unsupported',
    chatCapable: false,
    isEmbeddingOnly: true,
  },
];

function makeBaseProps(overrides: Partial<AISettingsProps> = {}): AISettingsProps {
  return {
    isElectron: true,
    aiProvider: 'disabled',
    aiMaskedKey: '',
    aiCredentialStatus: 'not_configured',
    aiServiceStatus: 'unknown',
    aiTesting: false,
    aiSwitching: false,
    aiFeedback: null,
    aiFeedbackTone: 'neutral',
    ollamaModel: '',
    ollamaModels: [],
    ollamaInspection: null,
    ollamaLoading: false,
    ollamaSelecting: false,
    onSelectProvider: vi.fn(),
    onTestConnection: vi.fn(),
    onSaveCredential: vi.fn(),
    onRemoveCredential: vi.fn(),
    onRefreshOllama: vi.fn(),
    onSelectOllamaModel: vi.fn(),
    ...overrides,
  };
}

describe('AISettings UI & status helpers', () => {
  describe('provider selector rendering', () => {
    it('renders exactly Gemini, Ollama, and Disabled radio options with accessible roles', () => {
      const html = renderToStaticMarkup(React.createElement(AISettings, makeBaseProps({ aiProvider: 'disabled' })));

      expect(html).toContain('role="radiogroup"');
      expect(html).toContain('aria-label="AI provider"');
      const radioMatches = html.match(/role="radio"/g) || [];
      expect(radioMatches).toHaveLength(3);
      expect(html).toContain('Gemini');
      expect(html).toContain('Ollama');
      expect(html).toContain('Disabled');
      expect(html).toContain('Cloud AI · Gemini 4 Hydrogen');
      expect(html).toContain('Local AI · Runs on this device');
      expect(html).toContain('AI off · Local tools only');
    });

    it('disables provider options and actions during switching or testing to prevent duplicate clicks', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'gemini',
            aiMaskedKey: '••••••••••••1234',
            aiTesting: true,
            aiSwitching: true,
          })
        )
      );

      expect(html).toContain('Testing...');
      expect(html).toContain('disabled=""');
    });
  });

  describe('Gemini Settings rendering', () => {
    it('displays fixed Gemini 4 Hydrogen label with no Gemini model selector dropdown', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'gemini',
            aiMaskedKey: '••••••••••••8901',
            aiCredentialStatus: 'verified',
            aiServiceStatus: 'available',
          })
        )
      );

      expect(html).toContain(GEMINI_MODEL_DISPLAY_NAME);
      expect(html).not.toContain('<select');
      expect(html).toContain('••••••••••••8901');
      expect(html).toContain('Verified');
      expect(html).toContain('Connected');
      expect(html).toContain('Change');
      expect(html).toContain('Remove');
      expect(html).toContain('Test Connection');
    });

    it('shows API key input and accurate invalid/rate-limited states', () => {
      const invalidHtml = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'gemini',
            aiCredentialStatus: 'invalid',
            aiServiceStatus: 'unknown',
            aiFeedback: 'API key stored, but verification failed: Invalid API key. Gemini remains disabled until verified.',
            aiFeedbackTone: 'error',
          })
        )
      );

      expect(invalidHtml).toContain('id="gemini-api-key-input"');
      expect(invalidHtml).toContain('Invalid');
      expect(invalidHtml).toContain('Credential invalid');
      expect(invalidHtml).toContain('border-roa-clay');

      const rateLimited = getGeminiServicePresentation('rate_limited', 'verified', false);
      expect(rateLimited).toEqual({ color: 'clay', label: 'Rate limited' });

      const unverified = getGeminiServicePresentation('unknown', 'verified', false);
      expect(unverified).toEqual({ color: 'gray', label: 'Not verified' });

      const invalidCred = getGeminiCredentialPresentation('invalid');
      expect(invalidCred).toEqual({ color: 'red', label: 'Invalid' });
    });

    it('produces accurate save and test feedback messages and tones', () => {
      expect(
        getSaveCredentialFeedback(true, {
          provider: 'gemini',
          status: 'connected',
          isConfigured: true,
          credentialStatus: 'verified',
          serviceStatus: 'available',
        })
      ).toEqual({ tone: 'success', message: 'Credential saved and verified!' });

      const failedSave = getSaveCredentialFeedback(false, {
        provider: 'disabled',
        status: 'not_configured',
        isConfigured: true,
        credentialStatus: 'invalid',
        serviceStatus: 'unknown',
        lastErrorCategory: 'invalid_credential',
      });
      expect(failedSave.tone).toBe('error');
      expect(failedSave.message).toContain('verification failed');

      const rateTest = getTestConnectionFeedback('gemini', { success: false, code: 'rate_limited' });
      expect(rateTest.tone).toBe('warning');
      expect(rateTest.message).toContain('Rate limit');
    });
  });

  describe('Ollama Settings rendering', () => {
    it('renders connected state, installed count, model selector metadata, and disabled embedding-only option', () => {
      const inspection: OllamaInspectionResult = {
        reachable: true,
        version: '0.12.0',
        models: SAMPLE_MODELS,
        selectedModel: 'qwen3:8b',
        selectedModelInstalled: true,
        selectedModelToolSupport: 'supported',
        selectedModelChatCapable: true,
      };

      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'ollama',
            aiServiceStatus: 'available',
            ollamaModel: 'qwen3:8b',
            ollamaModels: SAMPLE_MODELS,
            ollamaCapability: 'supported',
            ollamaInspection: inspection,
          })
        )
      );

      expect(html).toContain('Connected and ready');
      expect(html).toContain('4 installed');
      expect(html).toContain('id="ollama-model-select"');
      expect(html).toContain('qwen3:8b · 8.0B · Q4_K_M · Tools');
      expect(html).toContain('gemma2:2b · 2.6B · Q4_0 · Text only');
      expect(html).toContain('Tools supported');
      expect(html).toContain('Embedding only — unavailable for chat');
      expect(html).toMatch(/<option[^>]*value="nomic-embed-text:latest"[^>]*disabled=""/);
    });

    it('renders empty model list guidance without auto-download controls or green connected status', () => {
      const inspection: OllamaInspectionResult = {
        reachable: true,
        version: '0.12.0',
        models: [],
        selectedModel: '',
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: false,
        errorCode: 'not_configured',
      };

      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'ollama',
            ollamaModels: [],
            ollamaInspection: inspection,
          })
        )
      );

      expect(html).toContain('Server reachable · No models installed');
      expect(html).toContain('0 installed');
      expect(html).toContain('ollama pull qwen3:1.7b');
      expect(html).toContain('ROA does not download models automatically');
      expect(html).not.toContain('Connected and ready');
    });

    it('renders missing selected model warning without silently substituting another model', () => {
      const inspection: OllamaInspectionResult = {
        reachable: true,
        version: '0.12.0',
        models: SAMPLE_MODELS,
        selectedModel: 'removed-model:latest',
        selectedModelInstalled: false,
        selectedModelToolSupport: 'unknown',
        selectedModelChatCapable: false,
        errorCode: 'error',
        error: 'Selected Ollama model "removed-model:latest" is not installed on the local server.',
      };

      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'ollama',
            ollamaModel: 'removed-model:latest',
            ollamaModels: SAMPLE_MODELS,
            ollamaInspection: inspection,
          })
        )
      );

      expect(html).toContain('Selected model missing');
      expect(html).toContain('removed-model:latest (missing — not installed)');
      expect(html).not.toContain('Connected and ready');
    });

    it('renders offline, timeout, and capability states accurately', () => {
      const offlineHtml = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'ollama',
            aiServiceStatus: 'offline',
            ollamaInspection: {
              reachable: false,
              models: [],
              selectedModel: 'qwen3:8b',
              selectedModelInstalled: false,
              selectedModelToolSupport: 'unknown',
              selectedModelChatCapable: 'unknown',
              errorCode: 'offline',
              error: 'Ollama is not running or unreachable at http://localhost:11434.',
            },
          })
        )
      );

      expect(offlineHtml).toContain('Ollama offline');
      expect(offlineHtml).toContain('Retry');
      expect(offlineHtml).toContain('Reminders, timers, and Pomodoro continue working offline');

      const timeoutState = getOllamaRuntimeUIState({
        inspection: {
          reachable: false,
          models: [],
          selectedModel: 'qwen3:8b',
          selectedModelInstalled: false,
          selectedModelToolSupport: 'unknown',
          selectedModelChatCapable: 'unknown',
          errorCode: 'temporarily_unavailable',
          error: 'Local Ollama request timed out.',
        },
        selectedModel: 'qwen3:8b',
        isLoading: false,
        isTesting: false,
        serviceStatus: 'temporarily_unavailable',
      });
      expect(timeoutState.phase).toBe('timeout');
      expect(timeoutState.label).toBe('Request timed out');

      expect(getOllamaCapabilityPresentation('supported').label).toBe('Tools supported');
      expect(getOllamaCapabilityPresentation('unsupported').label).toBe('No tool support');
      expect(getOllamaCapabilityPresentation('unknown').label).toBe('Tool support unknown');
      expect(getOllamaCapabilityPresentation('unsupported', true).label).toBe('Embedding only');
      expect(formatOllamaModelOption(SAMPLE_MODELS[0])).toBe('qwen3:8b · 8.0B · Q4_K_M · Tools');
    });

    it('shows loading state while discovering local Ollama models', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          AISettings,
          makeBaseProps({
            aiProvider: 'ollama',
            ollamaLoading: true,
          })
        )
      );

      expect(html).toContain('Checking local server...');
      expect(html).toContain('Checking...');
    });
  });

  describe('Disabled Settings rendering', () => {
    it('confirms local productivity tools keep working and settings are preserved', () => {
      const html = renderToStaticMarkup(
        React.createElement(AISettings, makeBaseProps({ aiProvider: 'disabled' }))
      );

      expect(html).toContain('AI assistance is disabled');
      expect(html).toContain('Reminders, timers, Pomodoro');
      expect(html).toContain('preserved');
    });
  });

  describe('active AI readiness summary across dashboard views', () => {
    it('does not treat unverified Gemini or offline Ollama as ready', () => {
      expect(
        getActiveAIReadySummary({
          provider: 'disabled',
          status: 'not_configured',
          isConfigured: false,
          credentialStatus: 'not_configured',
          serviceStatus: 'unknown',
        }).isAvailable
      ).toBe(false);

      expect(
        getActiveAIReadySummary({
          provider: 'gemini',
          status: 'not_configured',
          isConfigured: true,
          credentialStatus: 'verified',
          serviceStatus: 'unknown',
        }).isAvailable
      ).toBe(false);

      expect(
        getActiveAIReadySummary({
          provider: 'gemini',
          status: 'connected',
          isConfigured: true,
          credentialStatus: 'verified',
          serviceStatus: 'available',
        })
      ).toMatchObject({ isAvailable: true, label: 'Ready (Gemini)', pipColor: 'sage' });

      expect(
        getActiveAIReadySummary({
          provider: 'ollama',
          status: 'connected',
          isConfigured: true,
          credentialStatus: 'not_configured',
          serviceStatus: 'available',
          ollamaModel: 'qwen3:8b',
        })
      ).toMatchObject({ isAvailable: true, label: 'Ready (Ollama)', pipColor: 'sage' });

      expect(
        getActiveAIReadySummary({
          provider: 'ollama',
          status: 'offline',
          isConfigured: true,
          credentialStatus: 'not_configured',
          serviceStatus: 'offline',
          ollamaModel: 'qwen3:8b',
        })
      ).toMatchObject({ isAvailable: false, label: 'Ollama offline' });
    });
  });
});
