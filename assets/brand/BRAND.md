# Marrow Brand & UI Specification

## 1. Identity & Aesthetic
- **Name:** Marrow
- **Tagline:** Build from the core.
- **Vibe:** Tactile, structural, high-contrast developer workstation. Warm organic bone/terracotta accents paired with deep burgundy and dark obsidian surfaces—never cold generic SaaS blue or neon AI gradients.
- **Logo Mark:** Stylized organic tree-stump and bone-marrow cross-section with wavy, layered natural growth rings (`logo.svg`).

## 2. Core Color Palette
- **Primary (Burgundy):** `#5C1A24` — Active borders, primary selection states, brand badges, subtle surface tints.
- **Secondary (Terracotta):** `#C85A32` — Primary action buttons, active tab indicators, focus rings, modified file badges.
- **Accent (Warm Bone):** `#F4EDE4` — Primary dark-mode text, light-mode canvas background, high-contrast icons.

### Extended UI Surface Scale (Dark Mode Default)
- **App Background / Terminal Canvas:** `#141011` (Obsidian Warm Black)
- **Sidebar / Artifact Panel Surface:** `#1D1718` (Dark Bark)
- **Elevated Cards / Modals / Hover:** `#282022` (Muted Umber)
- **Subtle Borders / Dividers:** `#3A2D30`
- **Muted Text / Line Numbers / Timestamps:** `#9E9189`
- **Primary Text:** `#F4EDE4` (Warm Bone)

### Semantic Status Colors (Harmonized)
- **Success / Passed Spec:** `#6B9E78` (Muted Sage)
- **Warning / Pending Review:** `#D99B43` (Warm Ochre)
- **Error / Failed Check:** `#D14949` (Crimson Rust)

## 3. Typography
- **UI Font:** `Inter`, `-apple-system`, `BlinkMacSystemFont`, sans-serif
- **Terminal & Spec Code Font:** `JetBrains Mono`, `Fira Code`, `Cascadia Code`, monospace
- **Hierarchy:**
  - Window / Pane Headers: `12px`, `600` weight, uppercase, `0.06em` letter-spacing, color `#9E9189`
  - Spec Markdown Body: `14px`, line-height `1.6`, color `#F4EDE4`
  - Terminal Output: `13px`, line-height `1.45`

## 4. Electron Layout & Component Rules
- **Window Chrome:** Frameless / custom titlebar (`#141011`) with subtle `1px solid #3A2D30` bottom border.
- **Split Panes:** Live Claude Code terminal on one side; live spec/artifact drawer (`requirements.md`, `outline.md`, diffs) on the other. Active pane gets a `1px` top or left highlight in `#C85A32` (Terracotta).
- **Artifact Tabs:** Inactive tabs in `#9E9189`; active tab in `#F4EDE4` with a `2px` bottom border in `#C85A32`.
- **Buttons:** Primary actions use `#C85A32` background with `#F4EDE4` text. Secondary actions use `#282022` background with `1px solid #5C1A24`.
- **Border Radius:** Crisp technical corners (`6px` for cards/modals, `4px` for buttons/badges, `0px` for pane dividers).
