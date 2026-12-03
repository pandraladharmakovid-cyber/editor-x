<p align="center">
  <img src="assets/banner.svg" alt="EDITOR X — the browser IDE that runs Node.js" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/build-passing-22c55e?style=for-the-badge&logo=vite&labelColor=030712" alt="build passing" />
  <img src="https://img.shields.io/badge/runtime-WebContainer-3b82f6?style=for-the-badge&labelColor=030712" alt="WebContainer runtime" />
  <img src="https://img.shields.io/badge/editor-Monaco-a855f7?style=for-the-badge&labelColor=030712" alt="Monaco editor" />
  <img src="https://img.shields.io/badge/terminal-xterm.js-22d3ee?style=for-the-badge&labelColor=030712" alt="xterm.js terminal" />
  <img src="https://img.shields.io/badge/scrollback-100%2C000%20lines-f59e0b?style=for-the-badge&labelColor=030712" alt="100k scrollback" />
  <img src="https://img.shields.io/badge/license-MIT-6b7280?style=for-the-badge&labelColor=030712" alt="MIT license" />
</p>

<p align="center">
  <img src="assets/typing.svg" alt="Typing: paste 100,000 lines — it just works" width="680" />
</p>

<p align="center">
  <b>A full VS Code-style development environment that runs entirely in your browser.</b><br/>
  Real Node.js · real terminal · real live preview — no install, no server, no waiting.
</p>

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Travel%20and%20places/Rocket.png" width="24" height="24" alt="rocket"/> Why EDITOR X?

<table>
  <tr>
    <td valign="top" width="50%">
      <h3>🧠 Everything runs in the tab</h3>
      <p>
        A real <b>WebContainer</b> boots an in-browser Node.js runtime, installs
        dependencies with <code>pnpm</code>, and starts your dev server —
        all with zero backend. Cross-origin isolation
        (<code>COOP/COEP</code>) is wired up so <code>SharedArrayBuffer</code>
        works and the runtime stays fast.
      </p>
      <h3>📦 Local Monaco, offline-safe</h3>
      <p>
        The <b>Monaco editor is bundled locally</b> with per-language web
        workers (TS/JS, HTML, CSS, JSON) — no CDN dependency, so the editor
        loads even behind strict COEP headers.
      </p>
    </td>
    <td valign="top" width="50%">
      <h3>⚡ Super Terminal <em>(the crown jewel)</em></h3>
      <p>
        Paste a <b>100,000-line file</b> and watch it stream at tens of MB/s
        with a live progress bar, cancel button, UTF-8-safe chunking, and
        bracketed-paste awareness. <b>Ctrl+F</b> searches the full
        100k-line scrollback. See the
        <a href="#-super-terminal">Super Terminal</a> section.
      </p>
      <h3>🎨 Heavy animations</h3>
      <p>
        Boot splash, gradient header hairline, staggered panel entrances,
        sheen/glow/scanline keyframes — all wrapped in a
        <code>prefers-reduced-motion</code> guard so accessibility is never
        an afterthought.
      </p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="assets/stats.svg" alt="Animated stats: 100k scrollback, sub-second paste, Ctrl+F search, 100% in-browser Node" width="900" />
</p>

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Objects/Desktop%20Computer.png" width="24" height="24" alt="terminal"/> Feature Map

```text
EDITOR X
├── 📁 Explorer ........... create / rename / delete files & folders, smart sorting
├── 📝 Editor ............. Monaco, 500k+ char large-file modes, autosave, Ln/Col
├── ⚡ Snippets ........... 13 web snippets (HTML/CSS/JS/React/Node) → cursor
├── 🔎 Terminal search .... Ctrl+F with match counter & overview-ruler highlights
├── 📦 Paste engine ....... 100k-line streaming, progress bar, save-as-file
├── 👁 Preview ............ sandboxed iframe, live reload on server-ready
├── 📤 Transfer ........... upload projects, download as ZIP (hand-rolled store)
└── 🚀 Deploy ............. Vercel deployment pipeline (see DEPLOY.md)
```

| Module | Status | Notes |
| :--- | :---: | :--- |
| WebContainer runtime | ✅ | boot → mount template → `pnpm install` → `pnpm run dev` |
| Monaco (local bundle) | ✅ | workers: `ts` `html` `css` `json` `editor` |
| Terminal paste engine | ✅ | chunked at line boundaries, surrogate-pair safe |
| Terminal search | ✅ | `xterm-addon-search`, incremental highlight |
| File tree | ✅ | root-aware sorting, drag-free simple UX |
| Live preview | ✅ | iframe sandbox, waits for `server-ready` |
| ZIP export | ✅ | zero-dependency stored-ZIP writer |
| Snapshots | ✅ | `createProjectSnapshot` / `restoreProjectSnapshot` |
| Vercel deploy | ✅ | see [`DEPLOY.md`](DEPLOY.md) |

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Hand%20gestures/Waving%20Hand.png" width="24" height="24" alt="wave"/> Quick Start

```bash
# 1 — clone
git clone https://github.com/pandraladharmakovid-cyber/editor-x.git
cd editor-x

# 2 — install (pnpm is the canonical lockfile)
pnpm install          # or: npx -y pnpm@9 install

# 3 — develop
pnpm dev              # http://localhost:5173 (COOP/COEP headers on)

# 4 — production build
pnpm build            # tsc + vite build → dist/
pnpm preview          # serve dist/ with the same isolation headers
```

> <b>!</b> The build script sets <code>NODE_OPTIONS=--max-old-space-size=3072</code>
> because bundling Monaco locally is memory-hungry. If your machine has more
> RAM, bump it; if the OS kills the build, <i>lower</i> it to match your
> available memory.

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Travel%20and%20places/High%20Voltage.png" width="24" height="24" alt="zap"/> Super Terminal

The terminal is the centerpiece of EDITOR X — engineered so that
<b>nothing you paste can ever hang, drop, or corrupt the shell.</b>

<p align="center">
  <img src="assets/terminal.svg" alt="Animated demo: 100k-line paste streaming into the terminal at 42 MB/s" width="760" />
</p>

### The paste pipeline

```text
  DOM paste event (capture)
        │
        ▼
  handleTerminalPaste ──► processPastedText
        │                       │
        │              ┌────────┴─────────┐
        │              │  Smart paste?     │  (small, bracketed fragments)
        │              │  yes → sendInput  │
        │              └────────┬─────────┘
        │                       │
        │              decision gate:
        │              ≥1000 lines OR ≥256 KB
        │              OR non-bracketed ≥50 lines
        │                       │
        │              ┌────────┴─────────┐
        │              ▼                  ▼
        │      streamPasteToShell   savePasteAsFile
        │      (progress + cancel)  (opens in editor)
        ▼
  sendInput(chunk)  →  serialized write chain  →  shell
```

### Why it survives 100,000 lines

| Concern | Solution |
| :--- | :--- |
| Canonical-mode 4095-byte line cap | chunks split at the **last newline** inside 16 KB windows |
| Split UTF-8 / surrogate pairs | chunker never cuts inside a multi-byte sequence |
| Multi-line paste executing line-by-line | wraps payload in `ESC[200~ … ESC[201~` **only when** `bracketedPasteMode` is on |
| Embedded `ESC[201~` escape injection | all `ESC` bytes stripped from the payload first |
| xterm 5.3 doesn't sanitize pasted ESC | sanitising happens in our engine, not upstream |
| UI freeze during 2 MB paste | `setTimeout(0)` yields between chunks, progress throttled to 80 ms |
| User regret | **Cancel** button emits the trailing `ESC[201~` so the shell never sticks in paste mode |
| Echo floods | byte counts piggyback on `updateStatsForInput` — shell output never touches React state |

<details>
<summary><b>Click: keyboard shortcuts inside the terminal</b></summary>

<br/>

| Keys | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>`</kbd> | (IDE-level) new terminal |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> | interrupt foreground process |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | search the scrollback |
| <kbd>Ctrl</kbd>+<kbd>L</kbd> | clear line |
| <kbd>F5</kbd> | restart dev server |
| <kbd>Ctrl</kbd>+<kbd>V</kbd> / paste | paste engine (dialog appears for huge pastes) |

</details>

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Objects/Artist%20Palette.png" width="24" height="24" alt="palette"/> Animation System

All motion lives in `src/index.css` as keyframes + `ax-*` utility classes:

```css
ax-animate-fade / -rise / -slide-left / -slide-right / -zoom / -pop
ax-stagger        — indexed entrance delays for lists & panels
ax-gradient-text  — animated multi-stop gradient headlines
ax-toast / ax-status-dot / ax-sheen / ax-shimmer / ax-scanline
ax-lift / ax-press / ax-glow-hover / ax-float / ax-caret
```

Boot sequence: a full-screen splash with spinner ring + indeterminate bar
while WebContainer mounts, then panels slide in from their own edges.
Every animation is disabled under <code>prefers-reduced-motion: reduce</code>.

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Objects/Light%20Bulb.png" width="24" height="24" alt="bulb"/> Web-Dev Snippets

Open a file, hit the ⚡ button (or the toolbar bolt), filter, click — the
snippet lands at your cursor with the caret placed on the `|` marker:

<details>
<summary><b>13 snippets across 5 categories</b></summary>

<br/>

| Category | Snippets |
| :--- | :--- |
| **HTML** | HTML5 boilerplate · CSS + JS includes |
| **CSS** | Flexbox centering · Responsive auto-fit grid · Media query |
| **JS** | `fetch` + `async/await` · Debounce · `DOMContentLoaded` |
| **React** | Function component · `useState` · `useEffect` subscription |
| **Node** | Express server · `fs/promises` `readFile` |

</details>

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Objects/Package.png" width="24" height="24" alt="box"/> Tech Stack

| Layer | Choice | Why |
| :--- | :--- | :--- |
| Runtime | `@webcontainer/api` 1.1.9 | real Node.js in a Web Worker |
| Editor | `monaco-editor` 0.55.1 (local) | COEP-safe, no CDN, full workers |
| Terminal | `xterm` 5.3 + `fit` + `web-links` + `search` | 100k scrollback, bracketed paste |
| State | `zustand` | tiny, no boilerplate |
| UI | React 18 + Tailwind | speed of iteration |
| Bundler | Vite 5 | COOP/COEP headers in dev *and* preview |
| Lockfile | **pnpm** | single canonical lockfile |

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Travel%20and%20places/Rocket.png" width="24" height="24" alt="deploy"/> Deployment

EDITOR X deploys on **Vercel** (repo connected) and also ships Netlify config:

```bash
git push origin main     # → Vercel auto-deploy / manual create_deployment
```

Full walkthrough, COOP/COEP notes, and troubleshooting: [`DEPLOY.md`](DEPLOY.md).

<details>
<summary><b>Architecture diagram</b></summary>

<br/>

```text
┌────────────────────────── Browser tab ──────────────────────────┐
│  React shell (App.tsx)                                         │
│  ┌──────────┬──────────────────────┬───────────┐               │
│  │ FileTree │  Monaco (local)      │  Preview  │               │
│  │          │  editor + workers    │  iframe   │               │
│  │          ├──────────────────────┤  sandbox  │               │
│  │          │  xterm  • 100k lines │           │               │
│  │          │  paste engine        │           │               │
│  └──────────┴──────────┬───────────┴───────────┘               │
│                        │                                       │
│              zustand store (useStore)                          │
│                        │                                       │
│              WebContainer (SharedArrayBuffer, COEP)            │
│              boot → install → dev server → server-ready        │
└────────────────────────────────────────────────────────────────┘
```

</details>

---

## <img src="https://raw.githubusercontent.com/Tarikul-Islam-Anik/Animated-Fluent-Emojis/master/Emojis/Hand%20gestures/Waving%20Hand.png" width="24" height="24" alt="hands"/> Contributing

1. Fork & create a feature branch (`git checkout -b feat/thing`)
2. `pnpm install && pnpm dev`
3. Keep `npx tsc --noEmit` green and `pnpm build` passing
4. Open a PR — screenshots of UI changes welcome

---

<p align="center">
  <img src="assets/banner.svg" alt="EDITOR X" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/made%20with-❤️%20%26%20WebContainer-ec4899?style=for-the-badge&labelColor=030712" alt="made with love" />
  <img src="https://img.shields.io/badge/status-production%20ready-22c55e?style=for-the-badge&labelColor=030712" alt="production ready" />
</p>

<p align="center">
  <sub>
    <b>EDITOR X</b> · a <code>pandraladharmakovid-cyber</code> project · MIT licensed
  </sub>
</p>
