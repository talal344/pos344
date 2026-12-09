# POS Pro design system

The business workspace uses a navy application header, horizontal module menus, quick actions, and a separate strip of internal tabs. Every module uses the available work area. The header measures the available width and moves excess categories into More. On phones, More stays beside a scrollable category rail and opens an expandable header dialog. Workspace tabs scroll horizontally.

## Tokens

| Role | Light default |
| --- | --- |
| Header | `#111C30` |
| Primary action | `#4F46E5` |
| Secondary action | `#0D9488` |
| Workspace | `#F8FAFC` |
| Cards and menus | `#FFFFFF` |
| Text | `#0F172A` |
| Secondary text | `#64748B` |
| Border | `#E2E8F0` |
| Success | `#16A34A` |
| Warning | `#F59E0B` |
| Danger | `#DC2626` |

Tokens live in the web stylesheet. Dark mode adjusts surfaces, text, borders, and action contrast. The type system uses the native sans-serif stack and tabular numeric figures for currency and quantities. The workspace uses 4-pixel spacing increments, compact controls, subtle shadows, and restrained color accents tied to a status or action.

## Components and behavior

- The product mark, application name, and theme colors have configuration entry points.
- Menu and dialog primitives provide keyboard focus, Escape dismissal, and screen-edge placement.
- Desktop menus open by click. Appearance and Themes offers optional pointer hover. Active styling follows the selected path, including nested entries inside More.
- Primary actions are filled. Secondary actions and table operations use quiet outlines or labeled icon buttons. Destructive actions require confirmation.
- Page content has distinct loading, empty, and error states. Chart values are also reachable in a table.
- Click and touch targets get visible focus. Text labels accompany unfamiliar icons. Menus keep actionable entries within reach on narrow displays.
- The dashboard, product browser, and forms share currency formatting, spacing, and status treatments. The dashboard shows server data for the selected business and branch.
