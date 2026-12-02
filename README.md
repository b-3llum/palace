# Palace

Local-first Windows desktop **AI Goal & Task Harness** — Tauri v2 (Rust) + React 19 + TypeScript + Tailwind CSS v4, SQLite on-device, optional self-hosted sync.

## Run

```sh
npx pnpm@9 install
npx pnpm@9 tauri dev          # dev
npx pnpm@9 tauri build        # installer in src-tauri/target/release/bundle
```

Checks: `cargo check` / `cargo test` in `src-tauri/`, `npx tsc --noEmit` at the root, `python test_sync.py` in `server/`.

## Layout

| Path | What |
| --- | --- |
| `src-tauri/migrations/` | `001_core_tables.sql` (spec schema, verbatim) + `002_…` (additive, see below) |
| `src-tauri/src/db.rs` | connection, migrations (`PRAGMA user_version`), `changes_log` writer |
| `src-tauri/src/crud.rs` | CRUD for goals / milestones / schedule_blocks / block_links + query helpers |
| `src-tauri/src/focus.rs` | Focus Chamber: clock overlays on every screen except the workspace screen (or all screens), global shortcuts |
| `src-tauri/src/ai_bridge.rs` | `claude -p` bridge: decompose, schedule, daily review |
| `src-tauri/src/ai_assist.rs` | AI → Plan: free-form requests → validated create goal / milestone / block actions |
| `src-tauri/src/sync.rs` | push cursor, LWW apply of remote changes |
| `src-tauri/src/settings.rs` | JSON settings in the app-config dir |
| `src-tauri/src/deploy.rs` | Settings → Server Deploy: `scp` + `ssh docker compose up` via the local OpenSSH client |
| `src/components/` | TimeBlockMatrix, BlockEditor, LinkChips, GoalDrawer, Scratchpad, FocusMode, FocusOverlay, AiPanel (Plan / Decompose / Schedule / Review), AiPlan, ResizeHandle, Settings (General / Sync Server / Server Deploy tabs) |
| `src/lib/api.ts` | typed wrappers for every Tauri command |
| `src/hooks/useSyncEngine.ts` | background sync loop (interval from settings, default 60 s), Sync Now, connection test |
| `src/hooks/useSettings.ts` | load/save the persisted settings |
| `server/` | FastAPI sync server (see `server/README.md`) |

Data lives in `%APPDATA%\dev.palace.harness\` (`palace.db`, `settings.json`).

## Deviations from the original spec (deliberate)

- **Focus mode:** *Workspace* (default) puts a clock (time, current task, elapsed) on every screen except the workspace screen (Settings → General; default = primary display), which stays usable. *Lock all* covers every screen. In-app `F` = default mode, `Shift+F` = lock all; the global shortcut (default `Ctrl+Alt+F`) toggles from anywhere. A *global* bare `F` would swallow the key in other apps, and global `Escape` is registered only in lock-all mode so apps on the workspace screen keep their Escape key.
- **Resizable panels:** drag the edge of the goals panel, AI panel or scratchpad; double-click to reset. Sizes persist.
- **Migration 002** adds `schedule_blocks.milestone_id` (needed for `get_unscheduled_milestones` and drag-from-drawer), `block_links.created_at/deleted_at` (soft delete like the other tables), and `sync_metadata.last_pushed_seq/last_pulled_at` (push by local seq, pull by server receive-time → immune to device clock skew).
- **Claude CLI prompt goes over stdin** (`claude -p --output-format text`), avoiding Windows quoting issues with `.cmd` shims. Timeout defaults to 30 s and is configurable in Settings (real requests often need longer).
- `synthesize_schedule` validates every model-proposed block against the actual free time; anything invalid/missing is placed by a deterministic packer (marked `source: "fallback"`).
- Deletes cascade softly: goal → milestones, block → links.
- Window `dragDropEnabled: false` — required on Windows for HTML5 drag-and-drop inside the webview.

## Font

OpenMono Nerd v1.001 (SIL OFL 1.1, `src/assets/fonts/OFL.txt`) — Regular, Bold, Italic WOFF2.
