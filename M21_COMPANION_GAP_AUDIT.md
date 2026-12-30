# M21.0 — Companion Experience Gap Audit

**Project:** ROA — Desktop Companion/Pet Application  
**Milestone:** M21.0 (audit only — no implementation changes)  
**Date:** 2026-12-30  
**Working tree:** Clean, on `main` (origin/main). No uncommitted changes.  
**Constraint status:** No source, asset, manifest, test, config, `.env`, or SQLite file was modified. Exactly one new file created: this report.

---

## 1. Executive Assessment

ROA has **not** achieved the original companion product vision. The reminder engine, timer engine, settings persistence, IPC surface, and window shell are present and unit-tested, but the floating desktop companion itself is a **thin, partially implemented shell**:

- The character system is declared data-driven (manifests + assets) but the renderer ignores manifest animation metadata and renders two **hardcoded inline SVG components** (`CatSvg`, `BunnySvg`). Adding a third character requires React code changes, not just a manifest + asset folder.
- Only 2 of a planned 10+ character packs exist, and the bundled assets are incomplete: `roa-cat` is missing `walk.png`, `thinking.png`, `reminding.png`, `celebrating.png`; `roa-bunny` has **zero** asset files. The PNG files that do exist are 704-byte stubs, not production artwork.
- Of the PRD's nine character states (Idle, Walking, Sleeping, Happy, Sad, Thinking, Excited, Reminding, Celebrating), **Sad and Excited are entirely absent** (not in the `PetMood` type, no rendering, no assets). The remaining states are implemented at best as CSS transforms or shared animations, with no frame-by-frame animation.
- "Walking" is movement of the Electron `BrowserWindow` itself (3px steps every 50ms) with a CSS bounce overlay; there is no leg/body walk animation. Movement is constrained to the **primary display work area only** — no multi-monitor support.
- Reminder/timer events reach the pet as a single mood + speech-bubble title with auto-dismiss. There is no message queue, so reminders arriving close together can overwrite/lose one another. There is no unique animation per event (celebration reuses the happy bounce).
- Proactive focus invitations described in design exploration are **absent**.
- No `prefers-reduced-motion` handling; pet animations run unconditionally.

**Verdict:** ROA is **not ready for Windows packaging** on companion-experience grounds. Substantial P0 companion work remains: original artwork production, true frame animation, the missing Sad/Excited states, natural multi-monitor walking, reminder/timer reactions, and manifest-driven character loading.

---

## 2. Original Product Vision Summary

Source documents inspected: `docs/01_PRD.md`, `docs/02_TRD.md`, `docs/03_APP_FLOW.md`, `docs/04_UI_UX_BRIEF.md`, `docs/05_BACKEND_SCHEMA.md`, `docs/06_IMPLEMENTATION_PLAN.md`, `docs/07_DECISIONS.md`, `DESIGN.md` (Midnight Companion).

Core identity (PRD §1, §3): ROA is a **local-first, Windows-first persistent desktop companion** featuring an animated character on the desktop; the companion and offline productivity (reminders, timers, Pomodoro) are the core product; AI is optional.

Key original requirements relevant to this audit:

| Area | Original requirement |
|------|----------------------|
| Pet window | Transparent, frameless, borderless; always-on-top; click-through; draggable; low footprint (PRD 3.1) |
| Character system | Modular pack architecture (~10 packs); `manifest.json` + animation assets + preview; original/anime-inspired/superhero characters; user-importable packs; selection + persistence; no copyrighted defaults (PRD 3.2, TRD §6) |
| Animation | Sprite-based animations (idle, walk, sleep, happy, sad, etc.); mood system; autonomous walking; speech bubbles (PRD 3.3) |
| Nine states | Idle, Walking, Sleeping, Happy, Sad, Thinking, Excited, Reminding, Celebrating (this audit) |
| Manifest schema | Animations with `file`/`frames`/`frameRate`/`loop`; moods; behaviors; assets spritesheet/atlas (TRD §6.1) |
| Asset layout | `assets/characters/<id>/` with per-state PNG sprite strips (04_UI_UX_BRIEF §12.1) |
| Movement | Autonomous walking across usable desktop work area; boundary reversal; multi-monitor aware (APP_FLOW §2.2, DECISIONS §1.19) |
| Reminder flow | Due reminder → Windows toast → pet speech bubble → dismiss/snooze → return to normal; queue additional messages (04_UI_UX_BRIEF §7.2) |
| Timer/Pomodoro | Start, focus, break, completion, celebration reaction, speech/receipt display, auto-return (APP_FLOW §12, PRD 3.5) |
| Focus invitations | Proactive focus invitations mentioned in design exploration |
| UX | Character is hero; no permanent dashboard panel around pet; previews in Settings; drag/right-click/double-click; character switch without window recreation; reduced motion (04_UI_UX_BRIEF §4, §8) |
| Midnight Companion direction | Restrained, calm floating companion; no bouncing particles / speech bubble spam / flashing (DESIGN.md §7) |

Later decisions that superseded originals:
- `DECISIONS.md` §1.13: single pet window, one active character (vs. multiple pets).
- `DECISIONS.md` §1.17/§1.18: in-place hot-switching; decoupled `characterId`/`mood`/`behavior` model.
- `DECISIONS.md` §1.19: low-frequency autonomous walking (~20 FPS, 3px steps) bounded to primary display `workArea`.
- `DECISIONS.md` §2 contradiction #1: "10+ packs" reduced to MVP 2 built-in characters; architecture claimed to support 10+.

---

## 3. Current Architecture

Companion-related files:

- `src/main/window-manager.ts` — creates 200×200 transparent frameless always-on-top pet window; primary-display workArea only; position persisted via `pet.position` setting; click-through via `setIgnoreMouseEvents`.
- `src/main/services/character-registry.ts` — scans `assets/characters/*/manifest.json`, validates with Zod, in-memory Map, `setActive` broadcasts `roa:character:changed`. **No `importPack` implementation** despite preload exposing `character.importPack`.
- `src/main/ipc/handlers.ts` — pet IPC: get/set position, alwaysOnTop, clickThrough, mood, behavior, getState, getWorkAreaBounds (primary display only), openContextMenu.
- `src/preload/index.ts` — exposes `window.roa` including `pet`, `character`, `reminders`, `timers`, `pomodoro`, `system`, `ai`, `settings`, `app`.
- `src/renderer/src/pet/PetApp.tsx` — pet entry; loads active character + mood; subscribes to `character:changed`, `pet:moodChanged`, `pet:reminderFired`, `pet:timerEvent`; renders speech bubble + `SpriteAnimator`.
- `src/renderer/src/pet/SpriteAnimator.tsx` — renders hardcoded `CatSvg` / `BunnySvg` inline SVG based on `characterId`; mood-driven eye/mouth changes; CSS animation classes; blink interval; **does not read `character.animations`** and does not load any PNG asset.
- `src/renderer/src/pet/hooks/usePetBehavior.ts` — behavior state machine; walks by calling `setPosition` every 50ms (3px steps); boundary reversal on primary workArea; naps/thinking moods; pauses on drag/reminder/sleeping.
- `src/shared/types/pet.ts` — `PetMood` = `idle \| happy \| sleeping \| thinking \| reminding \| celebrating` (6 states); `PetBehavior` = `idle \| walking \| sleeping \| interacting`.
- `src/main/services/reminder-engine/index.ts` — per-reminder `setTimeout`, 30s watchdog, startup/sleep-resume recovery, duplicate protection; `notifyPetWindow` sends `roa:pet:reminderFired`.
- `src/main/services/timer-engine/index.ts` + `src/main/services/system-service.ts` — send `roa:pet:timerEvent` on timer/focus/break/complete/lowBattery/systemIdle/systemActive/aiThinking/aiComplete.
- `src/main/tray.ts` — tray menu with Pet Mood submenu (Idle/Happy/Sleeping only).
- `src/renderer/src/dashboard/components/settings/CompanionSettings.tsx` — character grid (2 chars), mood dropdown (idle/happy/sleeping/thinking/celebrating — **no sad/excited**), visibility/always-on-top/click-through/reset.
- `src/renderer/src/dashboard/components/ui/CharacterPreview.tsx` + `CharacterCard.tsx` — hardcoded SVG previews; emoji fallback icon.

---

## 4. Character Roster and Asset Audit

### Bundled characters (`assets/characters/index.json`)

| id | name | manifest | asset files present | asset files referenced but MISSING |
|----|------|----------|---------------------|------------------------------------|
| roa-cat | Roa Cat | ✅ present | `idle.png`, `happy.png`, `sleep.png`, `preview.png` | `walk.png`, `thinking.png`, `reminding.png`, `celebrating.png` |
| roa-bunny | Roa Bunny | ✅ present | `manifest.json` only | `idle.png`, `walk.png`, `sleep.png`, `happy.png`, `thinking.png`, `reminding.png`, `celebrating.png`, `preview.png` |

### Asset file authenticity

All four `roa-cat` PNGs are **704 bytes** — far too small to be production character artwork (a blank 1×1 PNG is ~67–110 bytes). They are stub/placeholder files, not sprite strips. The manifests declare 2–8 frames per animation at 2–8 fps, but no multi-frame sprite sheets exist anywhere.

`roa-bunny` declares a full animation set (`idle`, `walking`, `sleeping`, `happy`, `thinking`, `reminding`, `celebrating`) with `preview: "preview.png"`, but **none of those files exist**.

### What the renderer actually draws

`SpriteAnimator.tsx:93-107` branches on `characterId === 'roa-bunny'` and renders one of two **hardcoded inline SVG components** (`CatSvg`, `BunnySvg`). The preview components (`CharacterPreview.tsx`) duplicate the same SVGs. The manifest's `animations` map (`frames`, `frameRate`, `loop`, `file`) is **never consumed** — `frameRate` is only used to set an `animStep` timer interval (`SpriteAnimator.tsx:37-45`), and `file` paths are never loaded.

### Consequence for the 10-character requirement

The registry *can* load additional manifests from `assets/characters/<id>/`, but the renderer cannot draw them: `SpriteAnimator` only handles `roa-cat` and `roa-bunny`. A 10th character requires editing `SpriteAnimator.tsx` (and `CharacterPreview.tsx`, `CharacterCard.tsx`) — i.e., code changes per character. **The architecture is not genuinely manifest/data-driven for rendering**, so the "at least ten character slots supported architecturally" requirement is NOT met in practice, despite the registry having no numeric limit.

### Artwork quality (original anime-inspired expectation)

- The inline SVG cat and bunny are **original designs** (no copied copyrighted anime characters) — satisfies the "no copyrighted characters" distribution constraint (PRD 3.2, DECISIONS §2 #4).
- They are simple, cute, and readable at small size, with basic emotion signaling (open/closed eyes, smile vs. neutral mouth, sleeping zzz, tail angle).
- They are **programmatic SVG illustrations**, not production-quality animation material: no frame-by-frame sequences, no sprite sheets, no separate expression assets.
- They are **not anime-inspired** in any distinctive sense; they are generic animal mascots with no strong silhouette or personality differentiation beyond ear length and a fluffy tail.
- No alignment evidence with "Midnight Companion" styling for the pet itself (the dashboard is Midnight-styled; the pet SVG uses its own warm neutral palette unrelated to the midnight sage/clay tokens).
- No high-contrast or reduced-motion variants.

---

## 5. Nine-State Emotion Matrix

PRD states audited individually. "Implemented" requires actual visible behavior + usable transition, not merely a name in a type.

| # | State | Type support | Visible behavior | Unique artwork/animation | Duration & transition | Returns to idle | Notes / evidence |
|---|-------|-------------|------------------|--------------------------|----------------------|-----------------|------------------|
| 1 | Idle | ✅ `PetMood` | ✅ CSS `pet-breathe` (3.5s scale) + SVG open eyes + blink every 3.6s | No (shared SVG idle) | Loop | N/A (baseline) | `SpriteAnimator.tsx:65-67`, `globals.css:53-60` |
| 2 | Walking | ✅ `PetBehavior` 'walking' | ⚠️ Window moves via `setPosition` 3px/50ms; CSS `animate-bounce-subtle` + `scaleX` flip | No (no leg animation; `walk.png` missing) | Until distance exhausted | ✅ via `stopWalking()` | `usePetBehavior.ts:50-85`, `SpriteAnimator.tsx:54` |
| 3 | Sleeping | ✅ `PetMood` | ✅ CSS `pet-sleep-pulse` + zzz floats + SVG closed eyes | No (shared SVG; `sleep.png` unused) | Loop | ✅ nap timer returns to idle after 8s | `usePetBehavior.ts:122-126`, `globals.css:74-83` |
| 4 | Happy | ✅ `PetMood` | ✅ CSS `pet-happy-bounce` + SVG smile + wide eyes | No (shared with celebrating; `happy.png` unused) | Loop while mood set | Manual/external | `SpriteAnimator.tsx:56-58, 166-170` |
| 5 | Sad | ❌ **absent** | None | None | None | N/A | Not in `PetMood` (`src/shared/types/pet.ts:3-10`); no `sad.png` referenced anywhere |
| 6 | Thinking | ✅ `PetMood` | ✅ "…" indicator + SVG blink lines | No (`thinking.png` missing) | Loop while mood set | Manual/external | `SpriteAnimator.tsx:63-64, 86-90` |
| 7 | Excited | ❌ **absent** | None | None | None | N/A | Not in `PetMood`; no assets |
| 8 | Reminding | ✅ `PetMood` | ✅ Speech bubble with reminder title (8s auto-dismiss) | No (`reminding.png` missing; bubble is CSS) | 8s fixed | ✅ timeout sets idle | `PetApp.tsx:53-68` |
| 9 | Celebrating | ✅ `PetMood` | ✅ Reuses happy bounce (CSS + SVG smile) | No unique art (`celebrating.png` missing) | Loop while mood set | Manual / double-click 4s | `PetApp.tsx:88, 145-155` |

Summary: 1 state fully implemented (Idle); 6 partial (Walking, Sleeping, Happy, Thinking, Reminding, Celebrating — CSS-only, shared, or missing asset); 2 missing entirely (Sad, Excited). **No state has frame-by-frame animation.**

---

## 6. Animation-Quality Assessment

| Aspect | Finding | Evidence |
|--------|---------|----------|
| Idle loop | CSS breathe transform on container, 3.5s | `globals.css:53-60`, `SpriteAnimator.tsx:100-102` |
| Blink | 180ms closed-eyes lines every 3.6s, idle/thinking only | `SpriteAnimator.tsx:24-33` |
| Walking cycle | None; window translation + CSS bounce | `usePetBehavior.ts:76`, `globals.css:135-137` |
| Direction change | `scaleX(-1)` flip of whole SVG | `SpriteAnimator.tsx:75` |
| Happy expression | Smile path + wide eyes, shared with celebrating | `SpriteAnimator.tsx:166-190` |
| Sad expression | Not implemented | `PetMood` type lacks `sad` |
| Sleeping animation | Closed-eye arcs + zzz + pulse | `SpriteAnimator.tsx:181-185, 79-84` |
| Thinking animation | "…" text + blink lines | `SpriteAnimator.tsx:86-90` |
| Excited animation | Not implemented | — |
| Reminder reaction | Speech bubble title only; no face/body change | `PetApp.tsx:159-202` |
| Celebration animation | Identical to happy | `SpriteAnimator.tsx:57-58` |
| Overlapping events | Single `activeReminder` slot; timer events use id `'system-timer-event'` and can clobber a real reminder; each event schedules own dismiss | `PetApp.tsx:103-126` |
| Real sprite animation | None. Manifest `frames`/`frameRate` declared but unused; PNG assets are 704-byte stubs; `roa-bunny` has no assets | `assets/characters/roa-cat/*`, `SpriteAnimator.tsx:37-45` |
| Window movement vs character animation | Movement = `BrowserWindow.setPosition`; visual "walk" = CSS bounce. Not unified; no leg animation synced to steps | `usePetBehavior.ts:76`, `SpriteAnimator.tsx:48-49` |
| Reduced motion (`prefers-reduced-motion`) | Not handled; animations unconditional | Searched `globals.css`, `PetApp.tsx`, `SpriteAnimator.tsx` — no `prefers-reduced-motion` |
| 60 FPS target | Walking loop runs at 20 FPS (50ms) by design | `DECISIONS.md §1.19`, `usePetBehavior.ts:50` |

**Animation verdict:** Characters do not look alive; they are static SVG illustrations with CSS transforms and a moving window. No frame-based animation exists despite manifests declaring it.

---

## 7. Walking and Desktop Movement Assessment

Implementation: `usePetBehavior.ts`.

- Autonomous movement after idle: ✅ random decision loop (idle interval from manifest defaults 5–15s; walk probability 0.35; walk distance 100–250px).
- Walking direction: ✅ random ±1, reverses at boundaries.
- Horizontal flipping: ✅ `scaleX(walkDirection)`.
- Screen boundary detection: ✅ but **primary display only** — `window-manager.ts:24-27` `getPrimaryWorkArea()` uses `screen.getPrimaryDisplay()`; `usePetBehavior.ts:56` `getWorkAreaBounds` IPC returns primary workArea. No multi-monitor awareness; pet cannot wander onto a secondary display.
- Taskbar avoidance: partial — `maxX = workArea.width - 210` assumes pet width; workArea excludes taskbar on primary display.
- Drag interaction: ✅ `onMouseDown` sets dragging, `stopWalking()`; `draggable-region` CSS.
- Position persistence: ✅ `pet.position` setting, debounced 400ms on `move` (`window-manager.ts:81-91`).
- Pause during active reminders: ✅ `hasActiveReminder` blocks walking start; `stopWalking()` on reminder fired (`PetApp.tsx:54`).
- Pause during manual interaction: ✅ drag pauses.
- Sleeping/idle transitions: ✅ behavior loop can set `sleeping` mood (6–10s) or `thinking` (4s), then returns to idle.
- Dashboard open/close: **no specific behavior** — pet continues regardless; no pause when dashboard opens.
- Multi-monitor positioning: **not supported** (primary display only).
- Display scaling / resolution changes: **no handling** of display topology change; no reposition on DPI/scale change.
- Always-on-top: ✅ (`alwaysOnTop` setting, `BrowserWindow` option).
- Click-through: ✅ (`setIgnoreMouseEvents(enabled, { forward: true })`).

**Distinction:** Window movement across desktop IS the "walking" — there is no separate visual walk cycle. The two do not work together as unified walking behavior (no leg animation synced to position steps).

---

## 8. Reminder, Timer, and Focus Interaction Assessment

### Reminder event flow

ReminderEngine (`reminder-engine/index.ts:171-387`) → `triggerReminder` → native `Notification` + `notifyPetWindow` sends `roa:pet:reminderFired` → `PetApp.tsx:53-68` sets `mood='reminding'`, `activeReminder`, speech bubble with `reminder.title` only → 8s `setTimeout` dismisses and returns to idle → `stopWalking()` during reminder.

- Multiple reminders close together: ⚠️ single `activeReminder` state slot; a second reminder overwrites the first (`setActiveReminder(reminder)` at `PetApp.tsx:55`). Each schedules an independent 8s dismiss checking `current?.id === reminder.id`, so the first reminder's dismiss no-op's but its content is already replaced — **earlier reminders are lost/overwritten**, no queue (contrary to `04_UI_UX_BRIEF §7.2` "Max concurrent: 1 bubble; Queue: Additional messages wait").
- Pet stops wandering during reminder: ✅.
- Speech message: title only, no description/emoji/flair (`PetApp.tsx:161-163`), contrary to brief's "character-tailored flair."
- Dismiss/snooze/open: dismiss button closes bubble (`PetApp.tsx:190-194`). No snooze/open action from the bubble; notification click opens dashboard (`reminder-engine/index.ts:325-327`).

### Timer / Pomodoro events

`timer-engine/index.ts:568` and `system-service.ts:230,273,283` send `roa:pet:timerEvent`. `PetApp.tsx:71-127` maps:
- `timerStarted`/`focusStarted`/`aiThinking` → `thinking`
- `breakStarted` → `happy`
- `timerCompleted`/`focusCompleted`/`aiComplete` → `celebrating` (5s)
- `lowBattery`/`systemIdle` → `sleeping` (6s)
- `systemActive` → `idle` (3s)

- Timer start/focus/break/completion: ✅ mood change + bubble.
- Celebration: reuses happy animation, no unique art.
- Speech/receipt display: title only via reused `activeReminder` slot (with synthetic id `'system-timer-event'`).
- Auto-return: ✅ timed dismiss.
- Problem: timer events write into the same `activeReminder` state as real reminders; a timer event can overwrite a displayed reminder and vice versa. No separation of concerns.

### Focus invitations

Design exploration mentions proactive focus invitations. **Not implemented** — no code path, no IPC, no UI for proactively inviting the user to focus. Confirmed absent via grep for `focus invitation|focusInvitation|proactive` (no matches in `src/`).

### AI-influenced mood

`ai-service.ts:457,485,521,523` sends `roa:pet:timerEvent` with `aiThinking`/`aiComplete` → pet shows `thinking`/`celebrating`. This is wired but shares the generic timer-event slot.

---

## 9. Dashboard and Floating-Pet Design Assessment

Against `04_UI_UX_BRIEF.md` and `DESIGN.md` (Midnight Companion):

- Transparent frameless floating pet: ✅ (200×200, `transparent: true`, `frame: false`, `alwaysOnTop`, `skipTaskbar`).
- Character is primary visual element: ✅ in pet window; SVG fills the 200×200.
- Speech messages temporary and restrained: ✅ auto-dismiss 8s; one bubble at a time (though no queue).
- No permanent dashboard panel around pet: ✅ pet is a separate window.
- Full illustrated companion in floating pet + preview area, not decorative artwork throughout dashboard tabs: ✅ (dashboard has no pet artwork except CharacterPreview/CharacterCard in settings).
- Character previews in Settings: ✅ (`CompanionSettings.tsx`, `CharacterPreview.tsx`) — but previews are hardcoded SVGs, not the manifest `preview.png`.
- Mood/companion controls: ✅ mood dropdown (idle/happy/sleeping/thinking/celebrating — missing sad/excited), visibility, always-on-top, click-through, reset position.
- Drag / right-click / double-click: ✅ all three; double-click toggles happy/celebrating/idle ("cheer up").
- Character switching without recreating window: ✅ IPC `roa:character:changed` hot-swap, `PetApp.tsx:41-45`.
- Accessibility / reduced motion: ❌ no `prefers-reduced-motion`; no ARIA on pet; pet is a `div` with title only.

Design-direction discrepancy: `DESIGN.md §7` calls for a "restrained and calm" companion with "no distracting animations, bouncing particles, speech bubble spam." The current pet uses continuous bounce/pulse animations and speech bubbles — tension with the later Midnight direction, but the brief (`04_UI_UX_BRIEF §3.4`) explicitly asks for idle breathe/walk/reaction animations, so the brief and DESIGN.md are partially contradictory on motion intensity.

---

## 10. Automated vs Manually Verified Behaviour

### Automated tests (vitest)

| Test file | Coverage | Relevance to companion |
|-----------|----------|------------------------|
| `tests/unit/pet-behavior.test.ts` | Pure mirror functions `calculateNextWalkPosition`, `handlePetEvent` (7 tests) | Tests logic *mirroring* `usePetBehavior`, not the actual component or rendering. Covers boundaries, reminder/interacting transitions, user mood set. |
| `tests/unit/character-manifest.test.ts` | Manifest Zod parsing (5 tests) | Validates `roa-cat`/`roa-bunny` manifests parse and animation keys exist. Does **not** check that referenced asset files exist. |
| `tests/unit/character-registry.test.ts` | Registry load/get/setActive (5 tests) | Confirms 2 bundled characters load and active-character persistence/broadcast. |
| `tests/unit/reminder-*.test.ts`, `timer-engine.test.ts` | Scheduler/calculator/repository | Backend reliability, not pet rendering. |
| `tests/integration/*-reliability.test.ts` | Reminder/timer timing with fake timers | Backend only; M10 report notes mock-DB failures, cannot verify pet reactions. |

### What has no automated coverage

- `SpriteAnimator.tsx` rendering (no test).
- Actual asset existence vs manifest references (no test).
- Multi-monitor / primary-display-only boundary.
- Click-through, drag, always-on-top runtime behavior.
- Sad/Excited absence (no test would catch missing enum members).
- Overlapping reminder message loss.
- Visual state transitions and durations.

**Conclusion:** Companion behaviour is **not** covered by automated tests; it requires real Electron runtime/visual QA (Playwright or manual), which does not exist in the repo (no `tests/e2e`, no Playwright config despite TRD §10 and IMPLEMENTATION_PLAN §8.4).

---

## 11. Requirement-to-Code Matrix

| Requirement | Source | Current implementation | Code evidence | Automated test | Runtime evidence | Status |
|---|---|---|---|---|---|---|
| Transparent frameless always-on-top pet window | PRD 3.1 | Implemented | `window-manager.ts:55-72` | No | Manual (M17 checklist) | IMPLEMENTED |
| Click-through mode | PRD 3.1 | Implemented | `window-manager.ts:196-200`, `handlers.ts:81-85` | No | Manual | IMPLEMENTED |
| Draggable + position persistence | PRD 3.1 | Implemented | `PetApp.tsx:173-177`, `window-manager.ts:81-91` | No | Manual | IMPLEMENTED |
| ~10 character slots architecturally | PRD 3.2, TRD §6 | Registry has no cap, but renderer hardcodes 2 | `character-registry.ts`, `SpriteAnimator.tsx:93-107` | `character-registry.test.ts` (loads 2) | No | PARTIAL |
| Character manifest + assets per pack | PRD 3.2, TRD §6.1 | Manifests loaded; animation metadata ignored by renderer | `character-registry.ts:44-49`, `SpriteAnimator.tsx:37-45` | `character-manifest.test.ts` (parse only) | No | PARTIAL |
| Original / anime-inspired characters | PRD 3.2 | Original SVG cat & bunny; not anime-inspired | `SpriteAnimator.tsx:113-331` | No | Visual | PARTIAL |
| User-importable packs | PRD 3.2, APP_FLOW §6.2 | **Not implemented** (`importPack` exposed in preload but absent from registry) | `preload/index.ts:62` vs `character-registry.ts` | No | No | MISSING |
| Graceful missing/corrupt asset handling | PRD 3.2 | Registry parse fallback; renderer has no missing-asset handling | `character-registry.ts:46-53, 57-73` | No | No | PARTIAL |
| Character selection & persistence | PRD 3.2 | ✅ `pet.activeCharacterId`, hot-swap IPC | `handlers.ts:215-228`, `PetApp.tsx:41-45` | `character-registry.test.ts` | Manual | IMPLEMENTED |
| State: Idle | PRD (this audit) | ✅ CSS breathe + SVG eyes + blink | `SpriteAnimator.tsx:65-67`, `globals.css:53-60` | No | No | IMPLEMENTED |
| State: Walking | PRD | ⚠️ Window moves; CSS bounce; no leg animation | `usePetBehavior.ts:50-85`, `SpriteAnimator.tsx:48-54` | `pet-behavior.test.ts` (mirror) | No | PARTIAL |
| State: Sleeping | PRD | ✅ CSS pulse + zzz + closed eyes | `SpriteAnimator.tsx:79-84, 181-185` | No | No | PARTIAL |
| State: Happy | PRD | ✅ CSS bounce + smile (shared w/ celebrating) | `SpriteAnimator.tsx:56-58` | No | No | PARTIAL |
| State: Sad | PRD | ❌ Absent from `PetMood`, no rendering, no asset | `pet.ts:3-10` | No | No | MISSING |
| State: Thinking | PRD | ✅ "…" + blink lines | `SpriteAnimator.tsx:63-64, 86-90` | No | No | PARTIAL |
| State: Excited | PRD | ❌ Absent from `PetMood`, no rendering, no asset | `pet.ts:3-10` | No | No | MISSING |
| State: Reminding | PRD | ✅ Speech bubble title, 8s dismiss | `PetApp.tsx:53-68` | No | No | PARTIAL |
| State: Celebrating | PRD | ⚠️ Reuses happy, no unique art | `SpriteAnimator.tsx:57-58`, `PetApp.tsx:145-155` | No | No | PARTIAL |
| Frame-based sprite animation | TRD §6.1, 04_UI_UX_BRIEF §12.1 | ❌ None; PNG stubs; `roa-bunny` no assets | `SpriteAnimator.tsx`, asset listing | `character-manifest.test.ts` (doesn't check files) | No | MISSING |
| Autonomous walking across usable desktop | PRD 3.3, DECISIONS §1.19 | ✅ but primary display only | `usePetBehavior.ts:50-85`, `window-manager.ts:24-27` | `pet-behavior.test.ts` (boundary mirror) | No | PARTIAL |
| Multi-monitor support | TRD §3 Q3, UI brief §4.1 | ❌ Primary display only | `window-manager.ts:24-27` | No | No | MISSING |
| Reminder → pet reaction | APP_FLOW §3.2, UI brief §7.2 | ✅ mood + bubble; no queue; overwrites | `reminder-engine/index.ts:382-387`, `PetApp.tsx:53-68` | No | No | PARTIAL |
| Timer/Pomodoro pet reaction | APP_FLOW §12, PRD 3.5 | ⚠️ generic mood+bubble, reuses reminder slot | `PetApp.tsx:71-127`, `timer-engine/index.ts:568` | No | No | PARTIAL |
| Celebration on timer completion | PRD 3.5 | ⚠️ reuses happy animation | `PetApp.tsx:86-89` | No | No | PARTIAL |
| Focus invitations | Design exploration | ❌ Absent | — | No | No | MISSING |
| Character previews in Settings | UI brief §5.4 | ✅ hardcoded SVGs | `CompanionSettings.tsx:78-80` | No | Manual | IMPLEMENTED |
| Mood controls | UI brief §4.4 | ⚠️ missing sad/excited | `CompanionSettings.tsx:26-32` | No | Manual | PARTIAL |
| Drag / right-click / double-click | UI brief §4.2 | ✅ | `PetApp.tsx:137-156` | No | Manual | IMPLEMENTED |
| Character switch without window recreation | DECISIONS §1.17 | ✅ | `handlers.ts:215-228`, `PetApp.tsx:41-45` | No | Manual | IMPLEMENTED |
| Reduced motion / accessibility | UI brief §3.1 #3, §8 | ❌ Not handled | — | No | No | MISSING |

---

## 12. Confirmed Product Gaps (P0 first)

**P0 — Blocking companion experience:**
1. **No production character artwork.** Bundled PNGs are 704-byte stubs; `roa-bunny` has zero assets; manifests reference missing files (`walk.png`, `thinking.png`, `reminding.png`, `celebrating.png` for roa-cat; all assets for roa-bunny). No sprite sheets or frame sequences exist.
2. **Rendering is not manifest-driven.** `SpriteAnimator` hardcodes `roa-cat`/`roa-bunny` SVG; adding characters requires code changes. Ten-character architectural requirement not met in practice.
3. **Missing states Sad and Excited** — absent from `PetMood`, no rendering, no assets (2 of the PRD's 9 states).
4. **No frame-based animation** for any state — all visual behavior is CSS transform or SVG attribute changes; "walking" is window translation only.
5. **Single-display movement only** — primary workArea boundary; no multi-monitor, no DPI/scaling handling.
6. **Reminder message loss/overlap** — single `activeReminder` slot, no queue; timer events share the slot.
7. **No focus-invitation feature** (described in design exploration, absent from code).
8. **No reduced-motion support** and no accessibility work for the pet.
9. **No automated or E2E tests** for pet rendering/behaviour; no Playwright setup despite being planned.

**P1 — Polish:**
- Unique animations per state (happy ≠ celebrating), distinct art per mood.
- Reminder bubble with description/flair, snooze/open actions from bubble, message queue.
- Speech receipts for timer/pomodoro completion.
- Multi-monitor positioning, display-change reposition, taskbar-aware bounds on all displays.
- Asset validation at load (fail gracefully on missing/corrupt files, per PRD graceful-handling requirement).
- Implement `character.importPack` for user-importable packs (preload already exposes it).

---

## 13. Recommended Milestone Sequence

Do not implement now. Suggested future work (P0 before optional expansion):

1. **Companion asset pipeline milestone** — produce original anime-inspired character artwork (Roa Cat + Roa Bunny minimum), frame-by-frame sprite strips for all nine states, preview images, manifests; validate all referenced files exist. Add asset-existence tests.
2. **Manifest-driven renderer milestone** — rework `SpriteAnimator` to load character assets from manifests (canvas or img-based sprite playback), support N characters without code changes, remove hardcoded SVG branches (keep as fallback only).
3. **True animation milestone** — frame-based idle/walk/sleep/happy/sad/thinking/reminding/celebrating cycles; synced walk-cycle + window movement; distinct art per state; durations/transitions per `04_UI_UX_BRIEF §3.4`.
4. **Missing states milestone** — add Sad and Excited to `PetMood`, rendering, transitions, assets.
5. **Natural movement milestone** — multi-monitor workArea enumeration, display-change/DPI handling, taskbar avoidance on all displays, smoother walk loop.
6. **Reminder/timer reaction milestone** — message queue, unique reactions per event, timer/pomodoro receipts, snooze/open from bubble, separation of reminder vs timer state.
7. **Character selection & preview milestone** — manifest `preview.png` used in previews, in-settings animation preview, import-pack UI (`character.importPack` implementation).
8. **Real Electron QA milestone** — Playwright E2E + visual regression for pet states, movement, multi-monitor, reduced motion; manual Windows verification per M17 checklist.

---

## 14. Release Blockers for Windows Packaging

Based on the P0 product requirements (companion is the core product, per PRD §1), the following block packaging readiness:

1. **Missing/incomplete character assets** — default distribution ships broken manifest references (files declared but absent) and 704-byte stub PNGs. Violates PRD 3.2 ("Each character: manifest.json + animation assets + preview image").
2. **Sad and Excited states entirely absent** — PRD requires all nine states with actual visible behaviour.
3. **No genuine frame animation** — PRD 3.3 requires sprite-based animations; none exist.
4. **Ten-character architecture not real** — renderer cannot add characters via manifest alone.
5. **No automated/E2E companion tests** — TRD §10 and IMPLEMENTATION_PLAN §8.4 planned visual/Playwright testing that does not exist.

Recommendation: do not proceed to Windows packaging until P0 gaps above are addressed. Non-companion features (reminders, timers, AI, tray, settings) are substantially complete and unit-tested.

---

## 15. Exact Files Inspected

Documents:
- `docs/01_PRD.md`, `docs/02_TRD.md`, `docs/03_APP_FLOW.md`, `docs/04_UI_UX_BRIEF.md`, `docs/05_BACKEND_SCHEMA.md`, `docs/06_IMPLEMENTATION_PLAN.md`, `docs/07_DECISIONS.md`
- `DESIGN.md` (Midnight Companion)
- `docs/M10-RELIABILITY-REPORT.md` (historical)
- `M17_WINDOWS_VERIFICATION.md` (historical)

Companion implementation:
- `src/renderer/src/pet/PetApp.tsx`
- `src/renderer/src/pet/SpriteAnimator.tsx`
- `src/renderer/src/pet/hooks/usePetBehavior.ts`
- `src/shared/types/pet.ts`
- `src/shared/types/settings.ts`
- `src/shared/types/ipc.ts`
- `src/shared/types/reminders.ts`
- `src/shared/types/timers.ts`
- `src/main/window-manager.ts`
- `src/main/services/character-registry.ts`
- `src/main/ipc/handlers.ts`
- `src/main/services/reminder-engine/index.ts`
- `src/main/services/timer-engine/index.ts`
- `src/main/services/system-service.ts`
- `src/main/tray.ts`
- `src/main/index.ts`
- `src/preload/index.ts`
- `src/renderer/src/styles/globals.css`
- `src/renderer/src/dashboard/components/settings/CompanionSettings.tsx`
- `src/renderer/src/dashboard/components/CharacterCard.tsx`
- `src/renderer/src/dashboard/components/ui/CharacterPreview.tsx`
- `src/renderer/src/dashboard/store/useRemindersStore.ts`

Assets:
- `assets/characters/index.json`
- `assets/characters/roa-cat/manifest.json` (+ idle.png, happy.png, sleep.png, preview.png)
- `assets/characters/roa-bunny/manifest.json` (no asset files)
- `assets/icons/tray.png`
- `src/renderer/public/preview-cat.png`

Tests:
- `tests/unit/pet-behavior.test.ts`
- `tests/unit/character-manifest.test.ts`
- `tests/unit/character-registry.test.ts`
- `tests/unit/reminder-calculator.test.ts`, `reminder-repository.test.ts`, `reminder-notification.test.ts`
- `tests/integration/reminder-reliability.test.ts`, `timer-reliability.test.ts`
- `tests/unit/timer-engine.test.ts`, `timer-notification.test.ts`
- `tests/unit/window-manager.test.ts`, `system-service.test.ts`

Config/tooling: `package.json`, `electron.vite.config.ts`, `tsconfig.json`, `tsconfig.web.json`, `tsconfig.node.json`, `tailwind.config.js`, `vitest.config.ts`, `.gitignore`.

---

## 16. Current Git State

- Repository: `D:\Antigrav-projects\roa-desktop-companion`
- Branch: `main`, up to date with `origin/main`
- Working tree: **clean** (no uncommitted changes)
- Last commit: `99cee22 fix(ai): harden cross-provider integration and validation`
- No commits, staging, or pushes were made during this audit. No files were modified; exactly one new file (`M21_COMPANION_GAP_AUDIT.md`) was created, which is currently untracked and was not staged.
