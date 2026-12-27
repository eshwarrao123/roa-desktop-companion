import React, { useState, useEffect } from 'react';
import { SectionLabel } from '../ui/SectionLabel';
import { AIStatusInfo } from '@shared/types/ai';
import { getActiveAIReadySummary } from '../settings/aiStatusHelpers';

interface QuickActionsProps {
  onNavigateToFocus: () => void;
  onNavigateToReminders: () => void;
  onNavigateToAI: () => void;
}

export const QuickActions: React.FC<QuickActionsProps> = ({
  onNavigateToFocus,
  onNavigateToReminders,
  onNavigateToAI,
}) => {
  const [statusInfo, setStatusInfo] = useState<AIStatusInfo | null>(null);

  useEffect(() => {
    if (window.roa?.ai?.getStatus) {
      window.roa.ai.getStatus().then(setStatusInfo).catch(console.error);

      const unsubscribe = window.roa.ai.onStatusChanged?.(setStatusInfo);

      return () => {
        unsubscribe?.();
      };
    }
    return undefined;
  }, []);

  const isAIAvailable = getActiveAIReadySummary(statusInfo).isAvailable;

  return (
    <div className="space-y-3">
      <SectionLabel>QUICK ACTIONS</SectionLabel>
      <div className="space-y-2">
        <button
          onClick={onNavigateToFocus}
          className="block text-secondary text-roa-sage hover:text-roa-sage-hover transition-colors"
        >
          Start Focus →
        </button>
        <button
          onClick={onNavigateToReminders}
          className="block text-secondary text-roa-sage hover:text-roa-sage-hover transition-colors"
        >
          New Reminder →
        </button>
        <button
          onClick={onNavigateToAI}
          className="block text-secondary text-roa-sage hover:text-roa-sage-hover transition-colors"
        >
          Ask Roa →
        </button>
        {!isAIAvailable && (
          <p className="text-xs text-roa-text-muted pt-1">
            Configure AI assistant in Settings
          </p>
        )}
      </div>
    </div>
  );
};
