# UI library evaluation and dashboard polish

Date: 2026-12-30  
Target: `solana-launcher/app/dashboard/page.tsx`  
Branch: `implementation/predeploy-readiness-20261226`

## Existing product constraints

The launcher is a Next.js App Router application using React 18.3.1, Tailwind CSS 3, Lucide icons and `framer-motion` 11. The dashboard currently has three navigation/action cards and explicitly reports that analytics metrics are unavailable. The wider project also contains separate Vite/React applications with different dependency versions and design systems.

The implementation must preserve the existing warm/dark theme tokens, localization, session states, semantic links, responsive grid and current information architecture. It must not invent financial metrics or introduce an unnecessary cross-app design-system migration.

## Review of the nine references

| Library | License / compatibility note | Decision for this dashboard |
|---|---|---|
| [Affect UI](https://github.com/flohoeller/affectui) | MIT. Its current README states React 19 as a requirement; launcher is React 18.3.1. | Do not install its components into this app yet. Revisit after a deliberate React upgrade or use only components verified to work on React 18. |
| [NumberFlow](https://github.com/barvian/number-flow) | MIT; React adapter available. | Good fit for live KPI values, but the dashboard explicitly has no analytics metrics yet. Do not animate placeholders or fabricate values. Revisit when real, timestamped metrics are wired. |
| [Magic UI](https://github.com/magicuidesign/magicui) | MIT; copy/paste component registry. | Useful reference for restrained micro-interactions. No full library install needed for three simple navigation cards. |
| [Liquid Glass React](https://github.com/rdev/liquid-glass-react) | MIT; React 18+ peer dependency. | Not selected: strong refraction/glass effects would reduce contrast and clarity on a data-heavy trading surface, and may add GPU/compositing cost. Keep existing surfaces. |
| [dnd kit](https://github.com/clauderic/dnd-kit) | MIT; modern layered architecture with keyboard and pointer input support. | Not selected: dashboard cards are navigation links, not user-sortable widgets. Add only when a real reorder workflow is specified. |
| [bezier-easing](https://github.com/gre/bezier-easing) | MIT. | No runtime dependency needed. CSS already supports cubic-bezier; use a shared curve directly in Motion transitions. |
| [Motion](https://github.com/motiondivision/motion) | MIT. The app already depends on `framer-motion` 11, the prior package/API line. | Selected. Reuse the installed dependency and API; do not install a duplicate animation runtime or perform a broad migration. |
| [React Bits](https://github.com/DavidHDev/react-bits) | MIT + Commons Clause, which restricts selling/redistributing components as components. | Not selected for this dashboard. Avoid bringing in a decorative effect library where existing design primitives suffice; review the additional restriction before any reuse. |
| [Animate UI](https://github.com/imskyleen/animate-ui) | MIT + Commons Clause, with the same component resale/redistribution restriction. | Not selected. Its animated primitives are unnecessary for this small navigation surface; review licensing before any future adoption. |

## Implemented

In `solana-launcher/app/dashboard/page.tsx`:

- Added restrained entrance motion to the authenticated hero, action cards and metrics-unavailable status.
- Added a small stagger between the three action cards.
- Added low-amplitude hover lift and press feedback to cards.
- Improved icon container and arrow feedback using existing theme tokens.
- Added explicit visible focus treatments to primary navigation links.
- Used the existing `framer-motion` dependency and a single cubic-bezier curve: `[0.22, 1, 0.36, 1]`.
- Used `useReducedMotion` so users who request reduced motion receive no entrance, hover or press movement.
- Preserved session handling, translations, destinations, analytics-unavailable status and existing colors.

## Intentionally not implemented

- No animated KPI values: no real dashboard metrics are currently available.
- No drag-and-drop: no user-sortable dashboard widget model exists.
- No liquid-glass refraction or animated background effects: readability, restraint and runtime cost take priority.
- No additional UI packages or dependency upgrades.
- No changes to other applications in the monorepo.

## Validation status

This is a focused UI source change. It has not been built or browser-tested in this execution environment. GitHub Actions must validate the exact new commit before the change is considered verified. Visual acceptance should include desktop/mobile widths, keyboard navigation, the existing theme, and OS-level reduced-motion preference.

## References

- Affect UI: https://github.com/flohoeller/affectui
- NumberFlow: https://github.com/barvian/number-flow
- Magic UI: https://github.com/magicuidesign/magicui
- Liquid Glass React: https://github.com/rdev/liquid-glass-react
- dnd kit: https://github.com/clauderic/dnd-kit
- Bézier Easing: https://github.com/gre/bezier-easing
- Motion: https://github.com/motiondivision/motion
- React Bits: https://github.com/DavidHDev/react-bits
- Animate UI: https://github.com/imskyleen/animate-ui
