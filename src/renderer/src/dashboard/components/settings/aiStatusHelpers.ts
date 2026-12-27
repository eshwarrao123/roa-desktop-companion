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
import { StatusPipColor } from '../ui/StatusPip';

export const GEMINI_MODEL_DISPLAY_NAME = 'Gemini 4 Hydrogen';

export type FeedbackTone = 'success' | 'warning' | 'error' | 'neutral';

export interface ProviderStatusPresentation {
  color: StatusPipColor;
  label: string;
  detail?: string;
}

export interface OllamaCapabilityPresentation {
  color: StatusPipColor;
  label: string;
  description?: string;
}

export interface OllamaRuntimeUIState {
  phase: 'idle' | 'loading' | 'ready' | 'no_models' | 'no_selection' | 'missing_model' | 'embedding_only' | 'offline' | 'timeout' | 'error';
  color: StatusPipColor;
  label: string;
  detail?: string;
}

export function getGeminiCredentialPresentation(
  credentialStatus: AICredentialStatus
): ProviderStatusPresentation {
  switch (credentialStatus) {
    case 'verified':
      return { color: 'sage', label: 'Verified' };
    case 'invalid':
      return { color: 'red', label: 'Invalid' };
    default:
      return { color: 'gray', label: 'Not configured' };
  }
}

export function getGeminiServicePresentation(
  serviceStatus: AIServiceStatus,
  credentialStatus: AICredentialStatus,
  isTesting: boolean
): ProviderStatusPresentation {
  if (isTesting) {
    return { color: 'gray', label: 'Testing connection...' };
  }

  if (credentialStatus === 'invalid') {
    return { color: 'red', label: 'Credential invalid' };
  }

  switch (serviceStatus) {
    case 'available':
      return { color: 'sage', label: 'Connected' };
    case 'rate_limited':
      return { color: 'clay', label: 'Rate limited' };
    case 'daily_quota_exceeded':
      return { color: 'clay', label: 'Daily limit reached' };
    case 'temporarily_unavailable':
      return { color: 'clay', label: 'Temporarily unavailable' };
    case 'offline':
      return { color: 'gray', label: 'Offline' };
    default:
      return {
        color: 'gray',
        label: credentialStatus === 'verified' ? 'Not verified' : 'Not configured',
      };
  }
}

export function getOllamaCapabilityPresentation(
  capability: OllamaCapabilityState | undefined,
  isEmbeddingOnly?: boolean
): OllamaCapabilityPresentation {
  if (isEmbeddingOnly) {
    return {
      color: 'clay',
      label: 'Embedding only',
      description: 'This model cannot be used for chat.',
    };
  }

  switch (capability) {
    case 'supported':
      return {
        color: 'sage',
        label: 'Tools supported',
        description: 'Can create reminders, start timers, and run safe local actions.',
      };
    case 'unsupported':
      return {
        color: 'clay',
        label: 'No tool support',
        description: 'Text chat works, but reminders and timers must be managed from their tabs.',
      };
    default:
      return {
        color: 'gray',
        label: 'Tool support unknown',
        description: 'This server did not report tool-calling capabilities for this model.',
      };
  }
}

export function formatOllamaModelOption(model: OllamaModelInfo): string {
  const parts = [model.name];
  if (model.parameterSize) {
    parts.push(model.parameterSize);
  }
  if (model.quantizationLevel) {
    parts.push(model.quantizationLevel);
  }
  if (model.isEmbeddingOnly) {
    parts.push('Embedding only — unavailable for chat');
  } else if (model.toolSupport === 'supported') {
    parts.push('Tools');
  } else if (model.toolSupport === 'unsupported') {
    parts.push('Text only');
  }
  return parts.join(' · ');
}

export function getOllamaRuntimeUIState(params: {
  inspection: OllamaInspectionResult | null;
  selectedModel: string;
  isLoading: boolean;
  isTesting: boolean;
  serviceStatus: AIServiceStatus;
  lastErrorCategory?: string;
}): OllamaRuntimeUIState {
  const { inspection, selectedModel, isLoading, isTesting, serviceStatus, lastErrorCategory } = params;

  if (isTesting) {
    return {
      phase: 'loading',
      color: 'gray',
      label: 'Testing connection...',
    };
  }

  if (isLoading) {
    return {
      phase: 'loading',
      color: 'gray',
      label: 'Checking local server...',
    };
  }

  if (inspection) {
    if (!inspection.reachable) {
      if (inspection.errorCode === 'temporarily_unavailable') {
        return {
          phase: 'timeout',
          color: 'clay',
          label: 'Request timed out',
          detail: inspection.error || 'The local Ollama server did not respond in time.',
        };
      }
      return {
        phase: 'offline',
        color: 'gray',
        label: 'Ollama offline',
        detail:
          inspection.error ||
          'Start Ollama locally at http://localhost:11434 and click Refresh.',
      };
    }

    if (inspection.models.length === 0) {
      return {
        phase: 'no_models',
        color: 'clay',
        label: 'Server reachable · No models installed',
        detail: 'Ollama is running locally, but no chat models are installed yet.',
      };
    }

    if (!selectedModel) {
      return {
        phase: 'no_selection',
        color: 'gray',
        label: 'Model not selected',
        detail: 'Choose an installed local model below to enable Ollama chat.',
      };
    }

    const matched = inspection.models.find(
      (m) => m.name === selectedModel || m.model === selectedModel
    );
    if (!matched) {
      return {
        phase: 'missing_model',
        color: 'clay',
        label: 'Selected model missing',
        detail: `"${selectedModel}" is no longer installed on this Ollama server. Select another installed model or reinstall it manually.`,
      };
    }

    if (matched.isEmbeddingOnly || inspection.selectedModelChatCapable === false) {
      return {
        phase: 'embedding_only',
        color: 'clay',
        label: 'Model unavailable for chat',
        detail: `"${matched.name}" is an embedding-only model and cannot be used for chat.`,
      };
    }

    if (inspection.errorCode) {
      return {
        phase: 'error',
        color: 'clay',
        label: 'Connection failed',
        detail: inspection.error || 'Unable to verify the selected Ollama model.',
      };
    }

    return {
      phase: 'ready',
      color: 'sage',
      label: 'Connected and ready',
      detail: inspection.version ? `Ollama v${inspection.version}` : undefined,
    };
  }

  // Fallback when no live inspection has run yet in this session
  if (serviceStatus === 'offline' || lastErrorCategory === 'offline') {
    return {
      phase: 'offline',
      color: 'gray',
      label: 'Ollama offline',
      detail: 'Start Ollama locally at http://localhost:11434 and click Refresh.',
    };
  }

  if (serviceStatus === 'temporarily_unavailable' || lastErrorCategory === 'temporarily_unavailable') {
    return {
      phase: 'timeout',
      color: 'clay',
      label: 'Request timed out',
    };
  }

  if (!selectedModel) {
    return {
      phase: 'no_selection',
      color: 'gray',
      label: 'Model not selected',
    };
  }

  if (serviceStatus === 'available') {
    return {
      phase: 'ready',
      color: 'sage',
      label: 'Connected and ready',
    };
  }

  if (lastErrorCategory === 'error') {
    return {
      phase: 'error',
      color: 'clay',
      label: 'Connection failed',
    };
  }

  return {
    phase: 'idle',
    color: 'gray',
    label: 'Not checked',
  };
}

export function getActiveAIReadySummary(statusInfo: AIStatusInfo | null): {
  provider: AIProviderId;
  isConfigured: boolean;
  isAvailable: boolean;
  pipColor: StatusPipColor;
  label: string;
} {
  const provider: AIProviderId = statusInfo?.provider ?? 'disabled';

  if (provider === 'disabled') {
    return {
      provider,
      isConfigured: false,
      isAvailable: false,
      pipColor: 'gray',
      label: 'Disabled',
    };
  }

  if (provider === 'ollama') {
    const isConfigured = Boolean(statusInfo?.isConfigured && statusInfo?.ollamaModel);
    const serviceStatus = statusInfo?.serviceStatus ?? 'unknown';
    const isAvailable = isConfigured && serviceStatus === 'available';

    if (isAvailable) {
      return {
        provider,
        isConfigured,
        isAvailable,
        pipColor: 'sage',
        label: 'Ready (Ollama)',
      };
    }

    if (serviceStatus === 'offline') {
      return {
        provider,
        isConfigured,
        isAvailable: false,
        pipColor: 'gray',
        label: 'Ollama offline',
      };
    }

    if (serviceStatus === 'temporarily_unavailable') {
      return {
        provider,
        isConfigured,
        isAvailable: false,
        pipColor: 'clay',
        label: 'Ollama unavailable',
      };
    }

    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: isConfigured ? 'gray' : 'gray',
      label: isConfigured ? 'Configured (Ollama)' : 'Not configured',
    };
  }

  // Gemini
  const isConfigured = Boolean(statusInfo?.isConfigured);
  const serviceStatus = statusInfo?.serviceStatus ?? 'unknown';
  const isInvalid = statusInfo?.credentialStatus === 'invalid';
  const isAvailable = isConfigured && !isInvalid && serviceStatus === 'available';

  if (isInvalid) {
    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: 'red',
      label: 'Invalid key',
    };
  }

  if (isAvailable) {
    return {
      provider,
      isConfigured,
      isAvailable,
      pipColor: 'sage',
      label: 'Ready (Gemini)',
    };
  }

  if (serviceStatus === 'rate_limited') {
    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: 'clay',
      label: 'Rate limited',
    };
  }

  if (serviceStatus === 'daily_quota_exceeded') {
    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: 'clay',
      label: 'Daily limit reached',
    };
  }

  if (serviceStatus === 'temporarily_unavailable') {
    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: 'clay',
      label: 'Unavailable',
    };
  }

  if (serviceStatus === 'offline') {
    return {
      provider,
      isConfigured,
      isAvailable: false,
      pipColor: 'gray',
      label: 'Offline',
    };
  }

  return {
    provider,
    isConfigured,
    isAvailable: false,
    pipColor: 'gray',
    label: isConfigured ? 'Configured' : 'Not configured',
  };
}

export function getTestConnectionFeedback(
  provider: AIProviderId,
  res: { success: boolean; error?: string; code?: AIProviderStatus }
): { tone: FeedbackTone; message: string } {
  if (res.success) {
    return {
      tone: 'success',
      message:
        provider === 'ollama'
          ? 'Local Ollama connection and model verified successfully.'
          : 'Connection verified successfully.',
    };
  }

  if (provider === 'ollama') {
    if (res.code === 'offline') {
      return {
        tone: 'error',
        message: 'Ollama is not running locally. Start Ollama and try again.',
      };
    }
    if (res.code === 'temporarily_unavailable') {
      return {
        tone: 'warning',
        message: res.error || 'Local Ollama timed out or is temporarily unavailable. Please try again.',
      };
    }
    if (res.code === 'not_configured') {
      return {
        tone: 'warning',
        message: res.error || 'Ollama is reachable, but a local model must be installed and selected.',
      };
    }
    return {
      tone: 'error',
      message: res.error || 'Unable to verify local Ollama runtime.',
    };
  }

  // Gemini
  switch (res.code) {
    case 'invalid_credential':
      return {
        tone: 'error',
        message: 'Invalid API key. Please check your key from Google AI Studio.',
      };
    case 'daily_quota_exceeded':
      return {
        tone: 'warning',
        message:
          "Gemini's free daily limit has been reached. Your key is valid — try again after the quota resets.",
      };
    case 'temporarily_unavailable':
      return {
        tone: 'warning',
        message: 'Gemini is temporarily unavailable. Your key is valid — try again in a moment.',
      };
    case 'rate_limited':
      return {
        tone: 'warning',
        message: 'Rate limit reached. Please wait a moment and try again.',
      };
    case 'offline':
      return {
        tone: 'error',
        message: 'Network error: Unable to reach Gemini. Please check your internet connection.',
      };
    default:
      return {
        tone: 'error',
        message: `Connection failed: ${res.error || 'Unknown error'}`,
      };
  }
}

export function getSaveCredentialFeedback(
  verified: boolean,
  info: AIStatusInfo | null
): { tone: FeedbackTone; message: string } {
  if (verified && info?.serviceStatus === 'available') {
    return { tone: 'success', message: 'Credential saved and verified!' };
  }
  if (info?.credentialStatus === 'invalid' || info?.lastErrorCategory === 'invalid_credential') {
    return {
      tone: 'error',
      message: 'API key stored, but verification failed: Invalid API key. Gemini remains disabled until verified.',
    };
  }
  if (info?.lastErrorCategory === 'daily_quota_exceeded') {
    return {
      tone: 'warning',
      message: "API key stored, but verification could not complete: Gemini's free daily limit has been reached.",
    };
  }
  if (info?.lastErrorCategory === 'rate_limited') {
    return {
      tone: 'warning',
      message: 'API key stored, but verification hit a rate limit. Please test connection again shortly.',
    };
  }
  if (info?.lastErrorCategory === 'temporarily_unavailable') {
    return {
      tone: 'warning',
      message: 'API key stored, but Gemini is temporarily unavailable. Please test connection again in a moment.',
    };
  }
  if (info?.lastErrorCategory === 'offline') {
    return {
      tone: 'error',
      message: 'API key stored, but ROA could not reach Gemini. Check your internet connection and test again.',
    };
  }
  return {
    tone: 'error',
    message: 'API key stored, but verification failed. Gemini remains disabled until verified.',
  };
}
