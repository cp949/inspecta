# apps/demo

Interactive Next.js demo for `@cp949/inspecta-react`.

## Run

```sh
pnpm install
pnpm --filter web dev
```

Open [http://localhost:3000](http://localhost:3000).

## Structure

Single page (`/`); content switches via tabs across 3 sidebar sections. Switching is client state only — no route change — so the sidebar always stays mounted.

- WORKSPACE — dashboard for a single Inspecta instance, covering expand, edit, copy, and theme switching
- SCENARIOS — Adapters/Search/Style Lab/Virtualization scenarios shown with demo-only UI (selection notices, control panels, etc.)
- EXAMPLES — minimal Basic/Editing/Adapters/Virtualization examples. No demo-only UI — just a single copy-pasteable snippet of library usage code.

## Code layout

- `app/page.tsx` — sidebar tab state (`active`) and assembly of the 9 WORKSPACE/SCENARIOS/EXAMPLES sections
- `app/components/` — demo-only UI parts (Icon, Toggle/ColorControl/RangeControl/Metric, NavButton/SectionHeader)
- `app/demoCatalog.ts` — sample data and value adapter definitions
- `app/changeHandler.ts` — change handler for the sync/async accept/async reject demo

## Commands

```sh
pnpm --filter web dev
pnpm --filter web build
pnpm --filter web test
pnpm --filter web lint
pnpm --filter web check-types
```
