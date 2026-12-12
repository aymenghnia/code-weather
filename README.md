# ⛅ Code Weather Forecast

**A weather forecast for your code.** Every function gets a forecast right above it, based on how complex it is and how often it changes in git.

| | Forecast | What it means |
|---|---|---|
| ☀️ | **Sunny** | Clear skies. Ship it. |
| 🌤️ | **Fair** | A few clouds, nothing to worry about. |
| ⛅ | **Cloudy** | Getting complicated. Keep an umbrella nearby. |
| 🌧️ | **Rain** | Messy and/or changing a lot. Bring tests. |
| ⛈️ | **Storm** | Nobody touch this. |

```
⛈️ Storm: Nobody touch this.  (cx 31 · 142 lines · 17 commits)
function processOrder(order, user, opts) {
```

## Features

- **Forecast above every function.** Works in any language that has an outline (TypeScript, JavaScript, Python, Go, Rust, Java, C#, C/C++, PHP, Ruby, and more).
- **Hover for the breakdown.** Hover a function name to see exactly where the clouds come from: complexity, length, nesting, churn, recent activity and number of authors.
- **Click for advice.** Click a forecast for the full report and a tip on what to fix first.
- **Repo weather in the status bar.** `⛅ Repo: Cloudy` gives the whole codebase at a glance. Hover it for the storm watch list.
- **Repo forecast report.** Click the status bar item (or run **Code Weather: Show Repo Forecast**) for the 25 stormiest files, with their churn and main problem. Click a file to open it.
- **Stormiest functions in this file.** The file status item lists functions worst-first so you can jump straight to them.
- **Works on unsaved edits.** Blame runs on your editor buffer, so forecasts update as you type.
- **No account, no network, no telemetry.** Everything runs locally with your own `git`.

## How the forecast works

Each function gets a score. Higher means worse weather:

| Factor | Measured as | Max points |
|---|---|---|
| Complexity | Decision points: `if`, loops, `case`, `catch`, `&&`, `\|\|`, ternaries… | 40 |
| Length | Lines of code (comments and blank lines ignored) | 20 |
| Nesting | Deepest indentation level | 15 |
| Churn | Commits that changed this function, traced back through git history | 20 |
| Recent activity | Commits in the last 30 days | 15 |
| Many hands | Number of distinct authors | 8 |

☀️ under 10 · 🌤️ under 25 · ⛅ under 45 · 🌧️ under 70 · ⛈️ 70 and up

Complex code that nobody touches is a cloudy day. Complex code that changes every week is a storm: that's where bugs live.

The repo forecast uses the same idea per file (branch density, size, and `git log` churn over the last 180 days), weighted by file size.

## Commands

| Command | What it does |
|---|---|
| `Code Weather: Show Repo Forecast` | Open the repo report |
| `Code Weather: Stormiest Functions in This File` | Quick-pick list, worst first |
| `Code Weather: Toggle Forecasts Above Functions` | Hide or show the forecasts |
| `Code Weather: Refresh Forecast` | Re-read git history and rescan |

## Settings

| Setting | Default | Description |
|---|---|---|
| `codeWeather.lens.enabled` | `true` | Show forecasts above functions |
| `codeWeather.lens.minLevel` | `sunny` | Only show forecasts at or above this level (e.g. `rain` to see only problems) |
| `codeWeather.lens.style` | `full` | `full`, `compact` or `icon` |
| `codeWeather.git.enabled` | `true` | Use git blame/log for churn |
| `codeWeather.git.recentDays` | `30` | What counts as "recent" |
| `codeWeather.repo.windowDays` | `180` | How far back the repo report looks |
| `codeWeather.repo.maxFiles` | `1500` | Cap on files scanned for the repo report |

**Tip:** if all the sunshine is too much, set `"codeWeather.lens.minLevel": "cloudy"` and only bad weather shows up.

## Requirements

- `git` on your PATH for churn data. Without it you still get forecasts from code shape alone.
- A language extension that provides document symbols (most do) for per-function forecasts.

## Troubleshooting

- **No forecasts in a diff / compare view?** VS Code hides CodeLens in diff editors by default. Turn on `"diffEditor.codeLens": true` to see them there.
- **Nothing showing at all?** Open **View → Output** and pick **Code Weather** from the dropdown. It logs which repo was found, the repo score, and any errors.
- **Just opened VS Code?** Forecasts appear once the language server has finished starting (usually a few seconds).

## Contributing

Bug reports and ideas are welcome in [GitHub issues](https://github.com/aymenghnia/code-weather/issues).

```bash
npm install
npm test          # engine tests (scoring + git history tracing)
npm run package   # build the .vsix
```

Press F5 in VS Code to run the extension in a development window.

## License

MIT
