# HexPad

A fast, local-first text, code, structured-data, and hex editor built with Tauri, Rust, and TypeScript.

Everything runs offline with zero telemetry.

## Core Features

- **Text & Code Editing:** Syntax highlighting, multi-cursor (`Ctrl+D`), rectangular column selection (`Alt+Drag`), sticky scroll, code minimap, interactive Git gutter, bookmarks, and quick line tools.
- **Side-by-Side Split Editor:** Edit two files in parallel (`Ctrl+\`) with optional synchronized scrolling and live diff highlighting, plus tab groups with quick-action controls.
- **Structured Data & Hex:** Rich Markdown preview, JSON tree view, CSV grid view, and a synchronized split Hex view with byte-faithful editing.
- **Search, Command Palette & Macros:** Command Palette (`Ctrl+Shift+P`), Quick Open (`Ctrl+P`), project-wide search & replace in folders (`Ctrl+Shift+F` / `Ctrl+Shift+H`), and a macro recorder (`Ctrl+Alt+R` / `Ctrl+Alt+P`).
- **Customization & i18n:** Built-in visual Theme Editor with JSON theme import/export and 13 interface languages (EN, DE, FR, ES, IT, PL, NL, RU, ZH, JA, PT, KO, TR).

## Modular Plugin Ecosystem

HexPad ships with a lean ~4.5 MB core and zero forced bloat. Optional capabilities—such as **PDF Studio**, **Office Studio (.docx / .xlsx)**, **SQLite Browser**, **Archive Inspector**, **HTTP Scratchpad**, and **Local OCR**—live in the separate [hexpad-plugins](https://github.com/kernoli85-cyber/hexpad-plugins) repository and can be installed or removed anytime via the in-app Plugin Manager.

## Quickstart & Build

### Prerequisites
- Node.js 20+
- Rust toolchain (stable)
- Tauri v2 platform dependencies (Windows WebView2, macOS Xcode CLT, or Linux WebKitGTK)

### Development & Release Build
```bash
npm install
npm run tauri dev
npm run tauri build
```

## License

MIT — see [LICENSE](LICENSE).
