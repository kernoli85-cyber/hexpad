# HexPad

**Cross-platform, lightweight Swiss-Army-knife text & hex editor** built with Tauri 2, Rust and TypeScript, with a modular plugin architecture.

HexPad combines a full-featured text/code editor (CodeMirror 6) with a dual-pane hex editor, diff studio, large-file streaming and a built-in plugin manager. Since **v2.3.0** the application is a *lean core*: no plugins are compiled into the binary. All optional functionality lives in separate plugin packages from [kernoli85-cyber/hexpad-plugins](https://github.com/kernoli85-cyber/hexpad-plugins).

## Features

- **Text & code editing** with syntax highlighting for many languages, multi-cursor editing (`Ctrl+D`), bookmarks, quick open (`Ctrl+P`) and a command palette.
- **Dual-split hex editor** with undo/redo, plus side-by-side text/hex workflows.
- **Large-file streaming** so big files open without loading everything into memory.
- **Diff Studio** with linear-space Myers diff and intra-line token highlighting.
- **Interactive Git gutter** with hunk popup and revert, plus disk-diff gutter.
- **Sticky scroll**, minimap with syntax colors, Markdown preview and live tools.
- **Visual theme editor** with light/dark themes and freely configurable colors.
- **Two-row header**: a frameless, themeable window title bar (`#titlebar`, color `--titlebar-bg`) and the menu bar (`#menubar`) are two separate rows stacked on top of each other.
- **Plugin manager** (*Installed* and *Catalog / Install*): install, enable, disable and completely uninstall official plugins or your own `.hexpad-plugin` packages.
- **Portable mode** (`portable.flag` or `hexpad-portable.json` next to the executable), profile bundles, version snapshots and a macro recorder.
- **Localized UI** and a multi-language Windows installer/uninstaller (German, English, French, Spanish, Italian, Polish, Dutch).

## Lean-core architecture (v2.3.0)

| Part | Where | Notes |
| --- | --- | --- |
| HexPad core | this repository | Tauri/Rust backend + TypeScript frontend, generic plugin manager (`src-tauri/src/v230.rs`, `src/v230.ts`) |
| Official plugins | [hexpad-plugins](https://github.com/kernoli85-cyber/hexpad-plugins) | 12 standalone plugin packages, `catalog.json`, cross-platform Rust `native-helpers/` workspace, plugin template |

HexPad starts with **0 built-in plugins**. Plugins are loaded from the `plugins/` folder next to the application (or from the per-user plugin folder) and can be added at any time through the plugin manager. Heavy native functionality (Office, PDF, OCR, SQLite, archives, HTTP) runs in small, isolated helper binaries that ship only with the plugin that needs them.

## Plugins

Install plugins from the plugin manager's catalog, or open a `.hexpad-plugin` package via *Install*. The official catalog and packages are published in [kernoli85-cyber/hexpad-plugins](https://github.com/kernoli85-cyber/hexpad-plugins), which also contains a starter template for community plugins.

## Building from source

### Prerequisites

- [Node.js](https://nodejs.org/) 20 or newer and npm
- [Rust](https://www.rust-lang.org/tools/install) stable (1.77 or newer recommended)
- The Tauri 2 system dependencies for your platform: see the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```bash
git clone https://github.com/kernoli85-cyber/hexpad.git
cd hexpad
npm install
npm run tauri dev      # development build with hot reload
npm run tauri build    # release build + platform bundle
```

The frontend alone can be checked with `npm run build` (`tsc && vite build`).

### Windows

- Install Microsoft C++ Build Tools and the WebView2 runtime (preinstalled on Windows 10/11).
- `npm run tauri build` produces `hexpad.exe` in `src-tauri/target/release/` and an NSIS setup in `src-tauri/target/release/bundle/nsis/`.
- The NSIS installer (`src-tauri/nsis/installer.nsi` + `src-tauri/nsis/hooks.nsh`) shows a component page after the folder selection: **HexPad Core (Required)** plus optional plugin packages. The plugin files are read from `official-plugins/` in the repository root through relative paths, so check out the plugins repository there before building the installer:

  ```bash
  git clone https://github.com/kernoli85-cyber/hexpad-plugins.git official-plugins
  ```

  Build the native helpers in `official-plugins/native-helpers/` and copy each `hexpad-plugin-*.exe` into its plugin folder (see that repository's README). Without `official-plugins/` the core application still builds, but the NSIS bundle step cannot package the plugin components.
- `hooks.nsh` registers the Explorer context menu entry "Open with HexPad" and removes plugins and registry entries on uninstall.

### macOS

- Install Xcode Command Line Tools (`xcode-select --install`).
- `npm run tauri build` creates the `.app` bundle and a `.dmg` in `src-tauri/target/release/bundle/`.

### Linux

- Install the WebKitGTK 4.1 development packages and build tools, e.g. on Debian/Ubuntu:
  ```bash
  sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
  ```
- `npm run tauri build` creates `.deb`, `.rpm` and AppImage bundles (depending on installed tooling).

## Project layout

```
index.html, src/          Frontend (TypeScript, CodeMirror 6, styles)
src-tauri/                Rust backend (Tauri 2)
src-tauri/src/v230.rs     Generic plugin manager
src-tauri/nsis/           Windows NSIS installer template and hooks
```

## License

[MIT](LICENSE) © 2026 Oliver Kern / HexPad Contributors
