# Daybook design context

Daybook is a React/Vite daily workspace for diary entries, tasks and research.

- Keep the existing light paper palette: background `#f7f6f2`, surface `#fffefa`, primary `#265d4b`, sidebar `#e9ece5`.
- Body: DM Sans. Headings: Playfair Display.
- Reuse `paper-card`, `primary`, `quiet`, `heading-row`, `hint` and `eyebrow` from `src/daybook/daybook.css`.
- New pages retain the existing navigation, responsive bottom rail, spacing and quiet editorial typography.
- Show loading, failure and empty states. Keep visible keyboard focus and labelled fields.
- Notebook uses a source sidebar and reading workspace. Diary uses a selectable grid for multiple entries per date.
- Locker content is never rendered outside the unlocked locker view.

The 21st catalog search required sign-in, so implementation reused project components. Local 21st review reported no findings in the three changed page components.
