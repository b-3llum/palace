<p align="center">
  <img src="docs/images/banner.png" alt="Palace" width="100%">
</p>

<p align="center">
  A local-first desktop planner that turns goals into milestones and milestones into time blocks on your day.
</p>

<p align="center">
  <a href="https://github.com/b-3llum/palace/releases">Download</a> ·
  <a href="#features">Features</a> ·
  <a href="#sync-across-devices">Sync</a> ·
  <a href="#development">Development</a>
</p>

---

![Timeline and goals](docs/images/timeline.png)

## Features

- **Day timeline**: a full 24-hour grid of time blocks, colored by goal category, with a live "now" line. Drag a block's body to move it, its edges to resize it. Blocks can run past midnight (23:00–02:00) and continue on the next day. Overlaps are allowed but flagged with a warning.
- **Date picker**: click the date in the header for a month calendar. Days with blocks get a dot.
- **Keyboard**: in the timeline, `↑`/`↓` select a block, `Enter` edits, `Space` completes, `Delete` removes (with Undo), `N` adds a block in the next free slot.
- **Undo / redo**: `Ctrl+Z` and `Ctrl+Shift+Z` for edits to goals, milestones, blocks, links and tags (this session only).
- **Right-click a block** to duplicate it to another day, make it recurring, or delete it.
- **Tags**: tag blocks in the block editor and filter the timeline by tag from the Goals panel.
- **Week view**: switch between Day and Week above the timeline. Click a day or a block to jump into that day.
- **Recurring blocks**: open a block and choose **↻ Make recurring** (every day, weekdays, weekly or custom days). Manage series in **Settings → General**.
- **Analytics**: press `D` for weekly hours by category, daily completion rate and this week's progress per goal.
- **Reminders**: optional system notification 5–30 minutes before a block starts.
- **Export / import**: back up everything to one JSON file and import it on another machine.
- **Goals and milestones**: set a weekly hour target for each goal, break it into milestones, and drag milestones onto the timeline. Each goal has notes (the AI planner reads them), and completed or archived goals keep a summary: hours logged, completion rate and date range.
- **AI planning**: describe what you want in plain language. Claude proposes goals, milestones and blocks, and nothing changes until you apply them.
- **Focus mode**: a clock with your current task covers every screen except the one you work on. You can also lock every screen.
- **Links on blocks**: open a URL, an Obsidian note or a shell command straight from a block.
- **Scratchpad**: quick notes at the bottom, copyable as an Obsidian link.
- **Works offline**: everything is stored in a local SQLite database. Sync to your own server is optional.
- **Resizable panels**: drag a panel's edge to resize it and double-click to reset. Sizes are remembered.

### AI planning

![AI plan panel](docs/images/ai-plan.png)

Press `A` or click **✦ AI**. The **Plan** tab sees your goals, open milestones and the next 7 days; a badge shows the approximate size of the request in tokens. The other tabs break a goal into milestones, schedule unscheduled work, and write a daily review, which **Push to Obsidian** saves to `Daily Notes/YYYY-MM-DD.md` in your vault.

Requires the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) (`claude`) to be installed and signed in. Pick the model (CLI default, Opus or Sonnet) in **Settings → General**.

### Focus mode

![Focus clock on a side screen](docs/images/focus.png)

| Action | How |
| --- | --- |
| Focus (workspace screen stays free) | **Focus** button or `F` |
| Lock every screen | **Lock all** button or `Shift+F` |
| Toggle from any app | `Ctrl+Alt+F` (configurable) |
| Exit | **Exit Focus**, the global shortcut, or `Esc` in Lock all |

Pick your workspace screen in **Settings → General**.

### Settings

<p>
  <img src="docs/images/settings.png" alt="Settings: general" width="49%">
  <img src="docs/images/deploy.png" alt="Settings: server deploy" width="49%">
</p>

## Install

1. Download `Palace_x.y.z_x64-setup.exe` (or the `.msi`) from [Releases](https://github.com/b-3llum/palace/releases).
2. Run it. Builds are unsigned, so if Windows SmartScreen warns you, choose **More info → Run anyway**.

Your data lives in `%APPDATA%\dev.palace.harness\` (`palace.db`, `settings.json`).

## Sync across devices

Palace can sync to a small self-hosted server (FastAPI + SQLite in Docker).

- **From the app**: go to **Settings → Server Deploy**, enter your VPS's SSH details and click **Deploy**. Palace copies the server over `scp`, starts it with `docker compose`, and fills in the sync URL and token for you.
- **By hand**: see [`server/README.md`](server/README.md).

The server listens on `127.0.0.1` by default. To reach it from your devices, put it behind a TLS reverse proxy (nginx or Caddy) or an SSH/WireGuard tunnel. Don't expose plain HTTP to the internet.

## Development

Requires Node 20+, Rust (stable) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Windows.

```sh
npx pnpm@9 install
npx pnpm@9 tauri dev      # run in development
npx pnpm@9 tauri build    # installers in src-tauri/target/release/bundle
```

Tests: `cargo test` in `src-tauri/`, `npx tsc --noEmit` at the root, and `python test_sync.py` in `server/`.

Set `PALACE_DATA_DIR` to run against a separate database and settings folder (handy for demos and testing).

| Folder | What's inside |
| --- | --- |
| `src/` | React 19 + TypeScript + Tailwind v4 UI |
| `src-tauri/` | Tauri v2 / Rust backend: SQLite, focus overlays, Claude CLI bridge, sync, deploy |
| `server/` | Self-hosted sync server |

## Font

The bundled font is OpenMono Nerd (SIL OFL 1.1, see `src/assets/fonts/OFL.txt`).
