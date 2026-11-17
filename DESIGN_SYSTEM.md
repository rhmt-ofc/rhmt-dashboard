# DESIGN_SYSTEM.md

---

## 1. Project overview

- **Website / product name:** RHMT OFC · Ops Deck (`rhmt-dashboard`)
- **Website type:** Real-time dual-VPS cluster telemetry, AI account quota rotation pool, PM2 process & log operations console
- **Surface profile:** Dashboard/Admin (B2)
- **Platform:** Web (responsive desktop, tablet, and mobile-first touch dock)
- **Target users:** Tuan Rahmat (`rhmt ofc` — owner & operator of VPS-1 Gateway + VPS-2 Worker)
- **Main design goal:** Provide immediate cluster health judgment, rotation candidate visibility, live CPU/RAM/network instrumentation, and readable quota matrices across desktop and mobile without decorative noise or layout clipping.

## 2. Brand direction

- **Visual style:** Industrial Graphite Ops Deck — tactile stepped dark surfaces with mechanical key-press buttons, crisp instrumentation meters, and zero decorative gradients or glowing blobs.
- **Mood & tone:** Calm, surgical, high-contrast, trustworthy under 24/7 operational monitoring.
- **Design personality:** Brutalist / Technical-Engineering Instrument.
- **Design concept (one sentence):** A single-plane Ops Deck built around a top Cluster Verdict strip, live dual-node meters, an automated "Next Best Rotation" recommendation card, and a responsive quota matrix that collapses into stacked account cards on narrow viewports.
- **Adversarial-review verdict:** Covering the brand name leaves a recognizable Ops Deck organized around dual-VPS telemetry + multi-bucket AI quota rotation rather than a generic SaaS KPI grid. Weaknesses found and fixed during visual audit: (1) tablet top-bar squeezing brand title and search input, (2) quota matrix horizontal clipping and `100%` / `reset` text collisions on <= 860px viewports (converted to stacked 2x2 account cards), (3) process table clipping `Memori` at 375px, (4) missing mobile filter toggle and ambiguous `1h` day suffix (changed to `hr`).
- **Reference style used:** Reasoned from precision hardware/flight-deck telemetry consoles (Linear Dark / Grafana-inspired hairline tables / Vercel CLI status clarity) adapted strictly to stepped OKLCH graphite without purple-pink gradients or glass blobs.
- **Voice & UX copy:** Concise Indonesian technical operator copy; verb-first action labels (`Sync kuota`, `Jeda polling`), informative empty/loading/error copy (`Menunggu sampel telemetri berikutnya…`, `Tidak ada akun cocok dengan filter.`), zero filler.

## 3. Color system

All colors are defined as OKLCH tokens in `:root` inside `public/deck.css`.

| Role | Token | OKLCH | Usage |
|---|---|---|---|
| 60% — Dominant | `--bg` / `--well` | `oklch(15.5% 0.008 250)` / `oklch(12.5% 0.007 250)` | Page canvas, chart stage, log well, table wells |
| 30% — Secondary | `--surface` / `--surface-raised` | `oklch(20% 0.009 250)` / `oklch(24.5% 0.011 250)` | Bento deck cards, tactile buttons, mobile dock, toast |
| 10% — Accent | `--accent` / `--accent-ink` | `oklch(82% 0.15 78)` / `oklch(20% 0.05 70)` | Operator amber: primary CTA (`Sync kuota`), active model, active row badge, CPU series, focus ring |
| Instrument | `--cool` / `--cool-soft` | `oklch(78% 0.11 240)` / `oklch(30% 0.05 240)` | RAM trace, rotation score tag, process info tag |
| Status | `--ok` / `--warn` / `--bad` | `oklch(77% 0.15 152)` / `oklch(80% 0.15 70)` / `oklch(71% 0.17 25)` | Node online/offline, quota health levels, PM2 error lines |
| Ink | `--ink` / `--ink-2` / `--ink-muted` | `oklch(96% 0.004 250)` / `oklch(85% 0.008 250)` / `oklch(73% 0.012 250)` | Primary text, secondary copy, captions/labels |
| Structural rule | `--border` / `--border-strong` | `oklch(30% 0.012 250)` / `oklch(40% 0.014 250)` | 1px table dividers, fact cell hairlines, input borders |

**Computed WCAG Contrast Verification (sRGB linearized):**
- `--ink` on `--bg` / `--surface` / `--well`: `17.40:1` / `16.11:1` / `18.00:1` (AAA)
- `--ink-2` on `--surface` / `--well`: `11.45:1` / `12.79:1` (AAA)
- `--ink-muted` on `--bg` / `--surface` / `--surface-raised`: `8.18:1` / `7.58:1` / `6.79:1` (AA/AAA)
- `--accent-ink` on `--accent`: `10.24:1` (AAA)
- `--ok` on `--ok-soft`: `7.06:1`, `--warn` on `--warn-soft`: `6.95:1`, `--bad` on `--bad-soft`: `5.08:1`, `--cool` on `--cool-soft`: `6.87:1` (all >= 4.5:1 AA)

## 4. Typography system

- **Brand personality:** Technical-engineering instrumentation.
- **Font pairing:**
  - Display & Section Headings (`--font-display`): `Space Grotesk` (weights 500, 600, 700)
  - UI & Body (`--font-body`): `Plus Jakarta Sans` (weights 400, 500, 600)
  - Telemetry / Numerals / Logs (`--font-mono`): `JetBrains Mono` (weights 400, 500, 600) with `font-variant-numeric: tabular-nums slashed-zero`
- **Why these fonts fit:** `Space Grotesk` gives crisp geometric engineering authority to headings while `Plus Jakarta Sans` keeps prose comfortable and `JetBrains Mono` aligns live numeric readouts vertically.
- **Type scale:**
  - `--fs-display`: `clamp(26px, 3.2vw, 36px)` (Verdict H1)
  - `--fs-kpi`: `clamp(24px, 2.4vw, 30px)` (Rotation pick name)
  - `--fs-h2`: `17px` (Card titles)
  - `--fs-body`: `16px` (Base body, line-height `1.5`)
  - `--fs-sm`: `14px` (Controls, table cells, descriptions)
  - `--fs-cap`: `12.5px` (Monospace captions, metadata, table headers)

## 5. Layout system

- **Container:** Max width `1440px`, 12-column CSS grid (`gap: 16px`), fluid inline padding `clamp(12px, 3vw, 28px)`.
- **Desktop grid anatomy:**
  1. Sticky top control bar (`brand`, `SSE Live` pill, `search`, stream interval `1s/2s/5s`, `pause`, `export`, `Task Map`, `Sync kuota`)
  2. Row 1 (`s12`): Cluster Verdict banner + 4-fact summary strip
  3. Row 2 (`s4 + s4 + s4`): VPS-1 Gateway card, VPS-2 Worker card, Next Rotation Pick card
  4. Row 3 (`s8 + s4`): Interactive VPS-2 Telemetry Canvas + Reset Queue Timeline
  5. Row 4 (`s12`): AI Quota Matrix table (5 accounts × 4 quota buckets + status)
  6. Row 5 (`s7 + s5`): Sortable VPS-2 Processes table (`PM2`, `systemd`, top CPU) + Live Service Log Tail (`PM2`, `hermes-gateway`, `hermes-cron`, `hermes-errors`)
  7. Row 6 (`s6 + s6`): Live Agent Activity (`AGY + Hermes Worker` direct links to `/task-map?task=<id>`) + Hermes Cron Worker card (`systemd`, PID/RAM, default model/provider, recent executions)
  8. Row 7 (`s12`): GitHub Actions · Cloud Runners deck (`rhteaster-ui/remotion-runner` live execution table, artifacts badge, active runner banner with pulse indicator, and tactile Cloud Render Dispatcher console)
- **Breakpoints:**
  - `<= 1180px`: Telemetry/Procs/Logs/Row 6/Row 7 deck cards stack cleanly full-width (`s12`); GitHub Actions dual-pane interior collapses to single column; Node cards become 2-column (`s6`) + Pick spans `s12`.
  - `<= 1020px`: Top bar wraps search cleanly onto row 2 (`flex: 1 1 100%`) so brand and actions never squish.
  - `<= 860px`: Quota Matrix transforms from wide table into stacked 2×2 account cards with `data-label` headers.
  - `<= 760px`: Single-column deck, expandable mobile search toggle (`#searchToggleBtn`), 44px+ touch controls, compact process table fitting 375px without clipping, and fixed bottom navigation dock (`.dock`).

## 6. Component system

- **Component base:** Native semantic HTML5 + custom modular CSS (`public/deck.css`), zero external UI frameworks.
- **Buttons (`.btn`, `.btn--primary`, `.btn--icon`):** Tactile 2px bottom mechanical lip (`box-shadow`), `-1px` hover lift, `+2px` press depression, `.is-busy` spinner state, `min-height: 44px` on mobile.
- **Segmented Controls (`.seg`):** `aria-pressed` state switching for polling cadence (`1s/2s/5s`) and chart mode (`CPU + RAM` / `Jaringan`).
- **Cards (`.card`):** Raised `--surface` with subtle top highlight + grounded bottom shadow (`--shadow-tactile`), `border-radius: 16px` desktop / `12px` mobile.
- **Tags (`.tag`):** Pill status indicators paired with dot + text label (never color alone).
- **Chart (`#chart`):** High-DPI HTML5 `<canvas>` with pointer hover/tap scrub tooltip, keyboard arrow navigation (`ArrowLeft` / `ArrowRight` / `Escape`), live `aria-label`, and explicit `#chartEmpty` state.
- **Toast (`#toast`):** Non-blocking `role="status"` bottom notification with semantic icon + message.

## 7. Card & section style

- **Chosen style:** Stepped graphite surface elevation (`--bg` -> `--surface` -> `--surface-raised`, recessed `--well` for inputs, chart stage, and logs) with `--shadow-tactile`.
- **Radius:** `--r-sm: 8px`, `--r-md: 12px`, `--r-lg: 16px`.
- **Gradients / Glassmorphism:** None on cards or text; sticky top bar uses subtle `oklch(15.5% 0.008 250 / 0.94)` with `backdrop-filter: saturate(1.2) blur(8px)`.

## 8. Icon system

- **Icon library:** Bespoke inline SVG `<symbol>` sprite (`stroke-width: 1.8`, `stroke-linecap: round`, `stroke-linejoin: round`) in `public/index.html`.
- **Rules:** Uniform `16px` (`19px` in mobile dock), `currentColor`, zero emojis as structural icons, `aria-label` on every icon-only button.

## 9. Image & asset rules

- Brand mark uses custom inline SVG favicon (`RH` amber badge) and pure typographic mark. No stock or raster images needed.

## 10. Animation & interaction system

- **Transitions:** Functional `transform`, `opacity`, `background-color`, and `box-shadow` at `160ms–220ms cubic-bezier(.2, .8, .2, 1)`.
- **Meter fills:** GPU-composited `transform: scaleX(...)` (`500ms`).
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables all animations and transitions immediately.
- **Performance (targeted via the nine levers):** Zero framework bundle (~12KB HTML, ~19KB JS, ~17KB CSS), `display=swap` Google Fonts, `defer` script, GPU `scaleX` progress bars, single `2s` polling loop with pause toggle.

## 11. Accessibility rules

- Visible `2px solid var(--accent)` `:focus-visible` outline on every interactive element (hidden on mouse click).
- Full keyboard support: `Ctrl/Cmd + K` focuses filter, sortable table headers expose `aria-sort`, chart stage supports `ArrowLeft`/`ArrowRight`/`Escape`.
- Status never conveyed by color alone (paired with text tags and vector icons).

## 12. Anti-AI-slop rules

- **Approved palette:** Exclusively the OKLCH tokens listed in §3.
- **Pure `#000`/`#fff` used?** No.
- **Concept-test verdict:** Distinctively a dual-VPS + AI quota rotation Ops Deck; all visual audit defects fixed (tablet bar, mobile matrix cards, mobile search toggle, 375px process table, `16px` body font).
- **Project-specific exceptions:** `/task-map` (`public/task-map.html` + `public/task-map.css` + `public/task-map.js`) shares `public/deck.css` tokens and renders a `1520×760` n8n-style dot-grid workflow canvas + animated SVG Bezier edges for real-time cluster execution tracing via `/api/task-map/stream` (`fs.watch` + `2s` local probe):
  - **4 Triggers:** `Bot Telegram`, `Bot WhatsApp`, `CLI / Ops Deck`, `Hermes Cron`.
  - **Ingress & Transport:** `Prompt / Job`, `Terminal & Bus`, `VPS-1 · rdev`, `VPS-2 · worker` (with bidirectional `SSH ↔` bridge indicator).
  - **Dual Engines & 4 Sub-nodes:** `AGY Agent` (ports: `Model`, `Akun`, `Konteks`, `Skill / Mem`) + `Hermes Worker` (`systemd`, `cron.db`, `openrouter`).
  - **9 Execution Branches & Output Sink:** `Code & Files`, `Web & Riset`, `Browser & UI`, `Git & Deploy`, `PM2 & Infra`, `Cron & Timer`, `Media & PDF`, `Subagen & Swarm`, `Shell & VPS-2`, converging to `Output & Kirim`, plus `Ikuti Aktif` auto-follow toggle and vertical `Alur` mode sorting active nodes first.

## 13. Future page instructions

Every future page or panel added to `rhmt-dashboard` must reuse `public/deck.css` tokens, `Space Grotesk` / `Plus Jakarta Sans` / `JetBrains Mono` typography, stepped OKLCH graphite surfaces, inline SVG `<symbol>` icons, and the responsive breakpoint rules documented here.

## 14. Update policy

Update this `DESIGN_SYSTEM.md` immediately whenever tokens, typography, card styles, or layout breakpoints in `public/deck.css` change.
