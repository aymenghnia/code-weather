import * as path from 'path';
import * as vscode from 'vscode';
import type { RepoReport } from './repo';
import { WEATHER } from './scoring';

export class ReportPanel {
  private static current: ReportPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private report: RepoReport | undefined;

  static show(report: RepoReport | undefined, onRefresh: () => void) {
    if (ReportPanel.current) {
      ReportPanel.current.panel.reveal(vscode.ViewColumn.Active);
    } else {
      ReportPanel.current = new ReportPanel(onRefresh);
    }
    ReportPanel.current.update(report);
  }

  static updateIfOpen(report: RepoReport | undefined) {
    ReportPanel.current?.update(report);
  }

  private constructor(onRefresh: () => void) {
    this.panel = vscode.window.createWebviewPanel('codeWeather.report', 'Code Weather', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
    });
    this.panel.onDidDispose(() => (ReportPanel.current = undefined));
    this.panel.webview.onDidReceiveMessage(async (msg: { type: string; path?: string }) => {
      if (msg.type === 'refresh') onRefresh();
      if (msg.type === 'open' && msg.path && this.report) {
        const uri = vscode.Uri.file(path.join(this.report.root, msg.path));
        await vscode.window.showTextDocument(uri, { preview: true });
      }
    });
  }

  private update(report: RepoReport | undefined) {
    this.report = report;
    this.panel.title = report ? `${report.weather.icon} Code Weather: ${report.name}` : 'Code Weather';
    this.panel.webview.html = render(report);
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function render(r: RepoReport | undefined): string {
  const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const head = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>${CSS}</style></head><body>`;
  const script = `<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => {
  const row = e.target.closest('[data-path]');
  if (row) vscode.postMessage({ type: 'open', path: row.dataset.path });
  if (e.target.closest('#refresh')) vscode.postMessage({ type: 'refresh' });
});
</script></body></html>`;

  if (!r) {
    return `${head}<div class="empty"><div class="big">🛰️</div><h2>Gathering satellite data…</h2>
<p>Scanning the repo. If this stays empty, open a folder that is a git repository.</p>
<button id="refresh">Retry</button></div>${script}`;
  }

  const total = Math.max(1, r.scannedFiles);
  const bar = WEATHER.map((w) => {
    const n = r.counts[w.level];
    if (!n) return '';
    return `<div class="seg" style="flex:${n};background:${w.color}" title="${w.icon} ${w.label}: ${n} files"></div>`;
  }).join('');
  const legend = WEATHER.map(
    (w) => `<span class="chip"><span class="dot" style="background:${w.color}"></span>${w.icon} ${w.label} <b>${r.counts[w.level]}</b> <span class="muted">(${Math.round((r.counts[w.level] / total) * 100)}%)</span></span>`,
  ).join('');

  const rows = r.files
    .slice(0, 25)
    .map((f) => {
      const top = [...f.result.parts].sort((a, b) => b.points - a.points)[0];
      const why = top && top.points > 0 ? `${esc(top.label)}: ${esc(top.detail)}` : 'Looking good';
      return `<tr data-path="${esc(f.path)}" title="Open ${esc(f.path)}">
<td class="icon">${f.weather.icon}</td>
<td><div class="file">${esc(path.posix.basename(f.path))}</div><div class="muted small">${esc(path.posix.dirname(f.path) === '.' ? '' : path.posix.dirname(f.path))}</div></td>
<td class="num">${f.result.score}</td>
<td class="num">${f.lines}</td>
<td class="num">${f.commits}</td>
<td class="num">${f.recentCommits}</td>
<td class="num">${f.authors}</td>
<td class="small">${why}</td></tr>`;
    })
    .join('');

  const when = new Date(r.generatedAt).toLocaleTimeString();
  return `${head}
<header>
  <div class="big">${r.weather.icon}</div>
  <div>
    <div class="muted small">Today's forecast for <b>${esc(r.name)}</b></div>
    <h1>${esc(r.headline)}</h1>
    <div class="muted">${r.weather.label} · repo score <b>${r.score}</b> · ${r.scannedFiles} files · ${r.totalLines.toLocaleString()} lines · last ${r.windowDays} days of git history</div>
  </div>
  <button id="refresh" title="Rescan">↻ Refresh</button>
</header>
<section>
  <div class="bar">${bar}</div>
  <div class="legend">${legend}</div>
</section>
<section>
  <h2>Storm watch: 25 worst files</h2>
  <table>
    <thead><tr><th></th><th>File</th><th class="num">Score</th><th class="num">Lines</th><th class="num">Commits</th><th class="num">Recent</th><th class="num">Authors</th><th>Main factor</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="muted">No source files found.</td></tr>'}</tbody>
  </table>
</section>
<footer class="muted small">Updated ${when}${r.skippedFiles > 0 ? ` · ${r.skippedFiles} files skipped (too large, or over the codeWeather.repo.maxFiles limit)` : ''} · Click a file to open it.</footer>
${script}`;
}

const CSS = `
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 20px 28px; max-width: 1100px; }
h1 { margin: 4px 0 6px; font-size: 1.6em; }
h2 { font-size: 1.1em; margin: 28px 0 10px; }
.big { font-size: 64px; line-height: 1; }
header { display: flex; gap: 20px; align-items: center; }
header > div:nth-child(2) { flex: 1; }
.muted { color: var(--vscode-descriptionForeground); }
.small { font-size: 0.9em; }
button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 12px; border-radius: 3px; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
.bar { display: flex; height: 14px; border-radius: 7px; overflow: hidden; margin-top: 22px; gap: 2px; }
.seg { min-width: 4px; }
.legend { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; }
.chip { display: inline-flex; align-items: center; gap: 6px; }
.dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
table { border-collapse: collapse; width: 100%; }
th { text-align: left; font-weight: 600; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
td { padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: middle; }
tbody tr { cursor: pointer; }
tbody tr:hover { background: var(--vscode-list-hoverBackground); }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.icon { font-size: 20px; width: 28px; }
.file { font-weight: 600; }
footer { margin-top: 18px; }
.empty { text-align: center; margin-top: 80px; }
`;
