import React, { useEffect, useState } from 'react';
import type { CharacterManifest } from '@shared/types/pet';
import { buildSafePreviewUrl } from '../../../pet/petRendererHelpers';

export interface CharacterPreviewProps {
  character?: CharacterManifest | null;
  size?: number;
  alt?: string;
}

/**
 * Character-neutral Midnight Companion fallback emblem shared by previews and cards.
 * Contains no Cat/Bunny features, emojis, broken-image icons, or neon accents.
 */
export const NeutralCompanionFallback: React.FC<{ size: number; label: string }> = ({
  size,
  label,
}) => {
  return (
    <svg
      viewBox="0 0 120 120"
      role="img"
      aria-label={label}
      data-preview-fallback="true"
      className="w-full h-full"
      style={{ maxWidth: `${size}px`, maxHeight: `${size}px` }}
    >
      <ellipse cx="60" cy="100" rx="26" ry="4" fill="#080A09" opacity="0.55" />
      <rect
        x="31"
        y="26"
        width="58"
        height="66"
        rx="26"
        fill="#0F1210"
        stroke="#303631"
        strokeWidth="2"
      />
      <circle cx="60" cy="57" r="10" fill="none" stroke="#91C4A0" strokeWidth="2" />
      <circle cx="60" cy="57" r="3" fill="#91C4A0" />
    </svg>
  );
};

/**
 * Manifest-driven character preview using validated `roa-asset://` preview URLs.
 * Falls back cleanly to `NeutralCompanionFallback` for degraded/missing/invalid packs.
 */
export const CharacterPreview: React.FC<CharacterPreviewProps> = ({
  character = null,
  size = 120,
  alt,
}) => {
  const previewUrl = buildSafePreviewUrl(character);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl(null);
  }, [previewUrl]);

  const accessibleLabel =
    alt ??
    (character?.name
      ? `${character.name} companion preview`
      : 'Companion preview unavailable');

  const shouldShowImage = Boolean(previewUrl) && failedUrl !== previewUrl;

  return (
    <div className="w-full h-full flex items-center justify-center">
      {shouldShowImage && previewUrl ? (
        <img
          src={previewUrl}
          alt={accessibleLabel}
          loading="lazy"
          onError={() => setFailedUrl(previewUrl)}
          className="w-full h-full object-contain select-none"
          style={{ maxWidth: `${size}px`, maxHeight: `${size}px` }}
        />
      ) : (
        <NeutralCompanionFallback size={size} label={accessibleLabel} />
      )}
    </div>
  );
};
