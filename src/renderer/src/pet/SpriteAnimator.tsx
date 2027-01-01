import React from 'react';
import type { CharacterManifest, PetBehavior, PetMood } from '@shared/types/pet';
import { PetRenderer, type PetRendererProps } from './PetRenderer';
import { resolveAnimationKey } from './petRendererHelpers';

export interface SpriteAnimatorProps {
  character: CharacterManifest | null;
  mood: PetMood;
  behavior: PetBehavior;
  walkDirection?: 1 | -1;
  reminderTitle?: string | null;
  /** Optional DI passthrough for deterministic renderer testing. */
  rendererOverrides?: Pick<
    PetRendererProps,
    'createAssetLoader' | 'createAnimationPlayer' | 'onStatusChange'
  >;
}

/**
 * Character-independent companion sprite host.
 *
 * All hardcoded `CatSvg` / `BunnySvg` character-ID branches have been removed in M21.2d.
 * Delegates rendering exclusively to the manifest-driven Canvas 2D `PetRenderer`.
 */
export const SpriteAnimator: React.FC<SpriteAnimatorProps> = ({
  character,
  mood,
  behavior,
  walkDirection = 1,
  reminderTitle = null,
  rendererOverrides,
}) => {
  const animationKey = resolveAnimationKey(mood, behavior);
  const flipX = walkDirection === -1;

  return (
    <div
      className="relative w-44 h-44 flex items-center justify-center cursor-grab active:cursor-grabbing"
      data-animation-key={animationKey}
      data-flip-x={flipX ? 'true' : 'false'}
    >
      <PetRenderer
        character={character}
        animationKey={animationKey}
        flipX={flipX}
        reminderTitle={reminderTitle}
        {...rendererOverrides}
      />
    </div>
  );
};
