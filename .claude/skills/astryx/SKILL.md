---
name: astryx
description: "Astryx (Meta's open-source design system, astryx.atmeta.com) as a reference for usability and layout decisions. Use when designing or reviewing a page, table, form, filter bar or card layout and you want proven patterns, design rules or a page template to compare against, or when the user names Astryx. This project does NOT use the Astryx library: read its rules and templates, then apply them in the project's own components and CSS tokens (src/styles.css). Do not install @astryxdesign/core or rewrite UI in Astryx components unless the user explicitly asks to adopt it."
---

# Astryx as a design reference

Astryx is an open-source design system from Meta (React 19 + StyleX, 90+ components, page templates, design principles). Everything on its docs site is available to agents through its CLI. This project (React + Vite, its own components and tokens in `src/styles.css`) is **not** built on Astryx, so use Astryx for its knowledge, not its code.

Run the CLI from any folder; it answers outside a project:

```bash
npx -y @astryxdesign/cli search "<what you need>"   # components, hooks, docs, templates, themes in one ranked list
npx -y @astryxdesign/cli docs                       # list reference docs; then: docs <topic>
npx -y @astryxdesign/cli docs principles            # design principles
npx -y @astryxdesign/cli docs layout                # page frames, gaps, padding
npx -y @astryxdesign/cli component <Name>           # props, variants and usage notes for one component
npx -y @astryxdesign/cli build "<page idea>"        # which page template fits and which parts it lacks
npx -y @astryxdesign/cli template <name>            # print a page or block template to read
```

The site is astryx.atmeta.com; its `llms.txt` points to the same CLI.

## How to use it here

1. Before a UI change, look up the matching pattern: `search` / `build` for the page or part (a data table, a filter row, a detail panel, an empty state), then `component <Name>` for the states and variants Astryx covers.
2. Take the decisions, not the markup: density, what goes in rows versus cards, label and value hierarchy, which states a control needs (hover, focus, disabled, loading, empty, error), spacing rhythm, how a toolbar or a filter bar is laid out.
3. Build it with this project's existing components, class names and CSS variables. Never paste Astryx imports, StyleX code or its reset/CSS into the app.
4. Say in one line which Astryx pattern or rule you followed, so the user can look it up.

Rules from Astryx that transfer well to this project:

- Dense data is rows (a table or a list), not a stack of cards. A badge is for counts, not for long labels.
- Colours, spacing and radii come from tokens, never raw hex or px scattered page by page.
- A denser or roomier screen is a system-wide change to tokens, not gap and padding tweaks on one page.
- Start a new page from a known page structure (a template), not from a blank file.

## Adopting Astryx for real

Only if the user explicitly asks to move the UI onto Astryx: read `npx -y @astryxdesign/cli docs getting-started` and `docs cli/skill-places` first. `npx @astryxdesign/cli init` adds the library to the project and writes its own agent guidance (an AGENTS.md block or an `astryx-project` skill). Plan the migration with the user before running it; it changes every page.
