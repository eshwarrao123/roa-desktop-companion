# Synthetic Character Asset Test Fixtures

> **TEST DATA ONLY — NOT PRODUCTION ARTWORK.**
>
> Everything under `tests/fixtures/character-assets/` is minimal, procedurally
> generated synthetic test data used exclusively by:
> - `node scripts/validate-character-assets.mjs --mode=fixtures`
> - Vitest unit tests under `tests/unit/`
>
> Do **not** copy these files into `assets/characters/` or ship them in builds.
> They are deliberately small (`64×64` px per frame) valid RGBA PNG and lossless
> WebP images containing simple geometric test shapes with genuine alpha transparency.

## Fixtures

- `synthetic-fixture/` — Full 9-state canonical Manifest v2 fixture using valid transparent RGBA PNG horizontal strips (`64×64` px/frame).
- `synthetic-webp-fixture/` — Minimal Manifest v2 fixture using genuine `libwebp` lossless RGBA WebP images (`64×64` px/frame) plus `fallbacks` pointing to `idle`, proving WebP container/chunk/alpha validation and fallback resolution.
