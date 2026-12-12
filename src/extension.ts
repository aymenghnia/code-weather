import * as path from 'path';
import * as vscode from 'vscode';
import { Analyzer, breakdownMarkdown, formatAge, FunctionForecast } from './analyzer';
import { repoRoot } from './git';
import { RepoReport, scanRepo } from './repo';
import { ReportPanel } from './report';
import { Level, weatherByLevel, WEATHER } from './scoring';

let analyzer: Analyzer;
let output: vscode.OutputChannel;
const log = (msg: string) => output?.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`);
const reports = new Map<string, RepoReport>();
const scanning = new Map<string, Promise<RepoReport | undefined>>();
const rootCache = new Map<string, Promise<string | undefined>>();
const lensChanged = new vscode.EventEmitter<void>();

let repoItem: vscode.StatusBarItem;
let fileItem: vscode.StatusBarItem;
let rescanTimer: NodeJS.Timeout | undefined;

const cfg = () => vscode.workspace.getConfiguration('codeWeather');

export function activate(context: vscode.ExtensionContext) {
  output = vscode.window.createOutputChannel('Code Weather');
  analyzer = new Analyzer(log, (uri) => {
    // The language server may be ready now: redraw forecasts and the file item.
    lensChanged.fire();
    if (vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()) void updateFileItem();
  });
  log(`Code Weather ${context.extension.packageJSON.version} activated`);
  repoItem = vscode.window.createStatusBarItem('codeWeather.repo', vscode.StatusBarAlignment.Left, 50);
  repoItem.name = 'Code Weather: Repo Forecast';
  repoItem.command = 'codeWeather.showReport';
  fileItem = vscode.window.createStatusBarItem('codeWeather.file', vscode.StatusBarAlignment.Left, 49);
  fileItem.name = 'Code Weather: File Forecast';
  fileItem.command = 'codeWeather.fileForecast';

  context.subscriptions.push(
    output,
    { dispose: () => analyzer.dispose() },
    repoItem,
    fileItem,
    lensChanged,
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, new WeatherLensProvider()),
    vscode.languages.registerCodeLensProvider({ scheme: 'untitled' }, new WeatherLensProvider()),
    vscode.languages.registerHoverProvider({ scheme: 'file' }, new WeatherHoverProvider()),

    vscode.commands.registerCommand('codeWeather.showReport', showReport),
    vscode.commands.registerCommand('codeWeather.refresh', refreshAll),
    vscode.commands.registerCommand('codeWeather.fileForecast', fileForecastPicker),
    vscode.commands.registerCommand('codeWeather.explain', explain),
    vscode.commands.registerCommand('codeWeather.toggleLenses', async () => {
      const on = cfg().get<boolean>('lens.enabled', true);
      await cfg().update('lens.enabled', !on, vscode.ConfigurationTarget.Global);
      vscode.window.setStatusBarMessage(on ? '🌫️ Code Weather: forecasts hidden' : '☀️ Code Weather: forecasts on', 2500);
    }),

    vscode.window.onDidChangeActiveTextEditor(() => {
      void updateFileItem();
      void updateRepoItem(true);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === vscode.window.activeTextEditor?.document) scheduleFileItemUpdate();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      analyzer.invalidate(doc.uri);
      lensChanged.fire();
      void updateFileItem();
      scheduleRescan();
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => analyzer.invalidate(doc.uri)),
    vscode.window.onDidChangeWindowState((s) => {
      // Back from a terminal commit/checkout? Blame may be stale.
      if (s.focused) {
        analyzer.invalidate();
        lensChanged.fire();
        void updateFileItem();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('codeWeather')) return;
      analyzer.invalidate();
      lensChanged.fire();
      void updateFileItem();
      if (e.affectsConfiguration('codeWeather.repo') || e.affectsConfiguration('codeWeather.git')) refreshAll();
    }),
  );

  void updateFileItem();
  setTimeout(() => void updateRepoItem(true), 1500);
}

export function deactivate() {
  if (rescanTimer) clearTimeout(rescanTimer);
}

// ---------------------------------------------------------------------------
// CodeLens + hover
// ---------------------------------------------------------------------------

class WeatherLensProvider implements vscode.CodeLensProvider {
  onDidChangeCodeLenses = lensChanged.event;

  async provideCodeLenses(doc: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!cfg().get<boolean>('lens.enabled', true)) return [];
    const min = weatherByLevel(cfg().get<Level>('lens.minLevel', 'sunny')).rank;
    const style = cfg().get<string>('lens.style', 'full');
    const forecasts = await analyzer.analyze(doc);
    return forecasts
      .filter((f) => f.weather.rank >= min)
      .map(
        (f) =>
          new vscode.CodeLens(f.selectionRange, {
            title: lensTitle(f, style),
            tooltip: `${f.weather.label}: score ${f.result.score}. Click for the full breakdown.`,
            command: 'codeWeather.explain',
            arguments: [doc.uri, f.name, f.selectionRange.start.line],
          }),
      );
  }
}

function lensTitle(f: FunctionForecast, style: string): string {
  const { icon, label } = f.weather;
  if (style === 'icon') return icon;
  const stats = [`cx ${f.metrics.complexity}`];
  if (style === 'full') stats.push(`${f.metrics.lines} lines`);
  if (f.metrics.churn) stats.push(`${f.metrics.churn.commits} commit${f.metrics.churn.commits === 1 ? '' : 's'}`);
  if (style === 'compact') return `${icon} ${label} · ${stats.join(' · ')}`;
  return `${icon} ${label}: ${f.quip}  (${stats.join(' · ')})`;
}

class WeatherHoverProvider implements vscode.HoverProvider {
  async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
    if (!cfg().get<boolean>('lens.enabled', true)) return;
    const forecasts = await analyzer.analyze(doc);
    const f = forecasts.find((x) => x.selectionRange.contains(pos));
    return f ? new vscode.Hover(breakdownMarkdown(f), f.selectionRange) : undefined;
  }
}

async function findForecast(uri: vscode.Uri, name: string, line: number): Promise<FunctionForecast | undefined> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const all = await analyzer.analyze(doc);
  return all.find((f) => f.name === name && f.selectionRange.start.line === line) ?? all.find((f) => f.name === name);
}

async function explain(uri: vscode.Uri, name: string, line: number) {
  const f = await findForecast(uri, name, line);
  if (!f) return;
  const lines = f.result.parts.map((p) => `${p.label.padEnd(16)} ${p.detail}  →  ${p.points ? '+' + p.points : '0'}`);
  if (f.metrics.churn) lines.push('', `Last changed ${formatAge(f.metrics.churn.lastChanged)}.`);
  else lines.push('', 'No git history for this file: forecast uses code shape only.');
  lines.push('', tipFor(f));
  const choice = await vscode.window.showInformationMessage(
    `${f.weather.icon} ${f.name}: ${f.weather.label} (score ${f.result.score})`,
    { modal: true, detail: `"${f.quip}"\n\n${lines.join('\n')}` },
    'Repo Forecast',
  );
  if (choice === 'Repo Forecast') void showReport();
}

function tipFor(f: FunctionForecast): string {
  const top = [...f.result.parts].sort((a, b) => b.points - a.points)[0];
  if (!top || top.points === 0) return 'Tip: nothing to fix. Enjoy the sunshine.';
  switch (top.label) {
    case 'Complexity':
      return 'Tip: split the branches into smaller helpers, or use early returns.';
    case 'Length':
      return 'Tip: this function does a lot. Extract the separate steps.';
    case 'Nesting':
      return 'Tip: flatten the nesting with guard clauses.';
    case 'Churn':
    case 'Recent activity':
      return 'Tip: this code keeps changing. Add tests before the next edit.';
    default:
      return 'Tip: many people edit this. A short comment on intent goes a long way.';
  }
}

// ---------------------------------------------------------------------------
// Status bar: current file
// ---------------------------------------------------------------------------

let fileTimer: NodeJS.Timeout | undefined;
function scheduleFileItemUpdate() {
  if (fileTimer) clearTimeout(fileTimer);
  fileTimer = setTimeout(() => void updateFileItem(), 800);
}

async function updateFileItem() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc) return fileItem.hide();
  const forecasts = await analyzer.analyze(doc);
  if (doc !== vscode.window.activeTextEditor?.document) return; // editor switched meanwhile
  if (!forecasts.length) return fileItem.hide();

  const worst = forecasts.reduce((a, b) => (b.result.score > a.result.score ? b : a));
  const storms = forecasts.filter((f) => f.weather.level === 'storm').length;
  fileItem.text = storms > 1 ? `${worst.weather.icon} ${storms} storms here` : `${worst.weather.icon} File: ${worst.weather.label}`;

  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**File forecast:** ${forecasts.length} functions\n\n`);
  for (const w of [...WEATHER].reverse()) {
    const n = forecasts.filter((f) => f.weather.level === w.level).length;
    if (n) md.appendMarkdown(`${w.icon} ${w.label}: **${n}**  \n`);
  }
  md.appendMarkdown(`\nStormiest: \`${worst.name}\` (score ${worst.result.score})\n\n*Click to list functions.*`);
  fileItem.tooltip = md;
  fileItem.show();
}

async function fileForecastPicker() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const forecasts = [...(await analyzer.analyze(editor.document))].sort((a, b) => b.result.score - a.result.score);
  if (!forecasts.length) {
    void vscode.window.showInformationMessage('Code Weather: no functions found in this file (is a language extension installed?).');
    return;
  }
  const pick = await vscode.window.showQuickPick(
    forecasts.map((f) => ({
      label: `${f.weather.icon} ${f.name}`,
      description: `score ${f.result.score} · cx ${f.metrics.complexity} · ${f.metrics.lines} lines`,
      detail: f.quip,
      f,
    })),
    { placeHolder: 'Stormiest functions first. Pick one to jump to it.', matchOnDescription: true },
  );
  if (!pick) return;
  const r = pick.f.selectionRange;
  editor.selection = new vscode.Selection(r.start, r.start);
  editor.revealRange(r, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

// ---------------------------------------------------------------------------
// Status bar + report: whole repo
// ---------------------------------------------------------------------------

async function currentRoot(): Promise<string | undefined> {
  const doc = vscode.window.activeTextEditor?.document;
  const folder =
    (doc && doc.uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(doc.uri)) ||
    vscode.workspace.workspaceFolders?.[0];
  const dir = doc?.uri.scheme === 'file' ? path.dirname(doc.uri.fsPath) : folder?.uri.fsPath;
  if (!dir) return undefined;
  let p = rootCache.get(dir);
  if (!p) {
    p = repoRoot(dir);
    rootCache.set(dir, p);
  }
  return p;
}

function scan(root: string, force: boolean): Promise<RepoReport | undefined> {
  const existing = scanning.get(root);
  if (existing) return existing;
  if (!force && reports.has(root)) return Promise.resolve(reports.get(root));
  const p = scanRepo(root, {
    windowDays: cfg().get<number>('repo.windowDays', 180),
    recentDays: cfg().get<number>('git.recentDays', 30),
    maxFiles: cfg().get<number>('repo.maxFiles', 1500),
  })
    .then((r) => {
      reports.set(root, r);
      log(`Repo forecast for ${root}: ${r.weather.label} (score ${r.score}, ${r.scannedFiles} files)`);
      return r;
    })
    .catch((err) => {
      log(`Repo scan failed for ${root}: ${err?.stack ?? err}`);
      return undefined;
    })
    .finally(() => scanning.delete(root));
  scanning.set(root, p);
  return p;
}

async function updateRepoItem(allowScan: boolean, force = false) {
  if (!cfg().get<boolean>('git.enabled', true)) return repoItem.hide();
  const root = await currentRoot();
  if (!root) {
    log('No git repository found for the current editor or workspace: repo forecast hidden');
    return repoItem.hide();
  }

  let report = reports.get(root);
  if (!report || force) {
    if (!allowScan && !report) return;
    if (!report) {
      repoItem.text = '$(sync~spin) Forecasting…';
      repoItem.tooltip = 'Code Weather is scanning the repo';
      repoItem.show();
    }
    report = await scan(root, force);
  }
  if ((await currentRoot()) !== root) return; // user switched repos meanwhile
  if (!report) return repoItem.hide();

  repoItem.text = `${report.weather.icon} Repo: ${report.weather.label}`;
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`### ${report.weather.icon} ${report.headline}\n\n`);
  md.appendMarkdown(`**${report.name}** · score ${report.score} · ${report.scannedFiles} files\n\n`);
  for (const w of [...WEATHER].reverse()) {
    if (report.counts[w.level]) md.appendMarkdown(`${w.icon} ${w.label}: **${report.counts[w.level]}**  \n`);
  }
  const worst = report.files.slice(0, 3).filter((f) => f.weather.rank >= 2);
  if (worst.length) {
    md.appendMarkdown('\n**Storm watch:**  \n');
    for (const f of worst) md.appendMarkdown(`${f.weather.icon} \`${f.path}\` (${f.result.score})  \n`);
  }
  md.appendMarkdown('\n*Click for the full forecast.*');
  repoItem.tooltip = md;
  repoItem.show();
  ReportPanel.updateIfOpen(report);
}

async function showReport() {
  const root = await currentRoot();
  if (!root) {
    void vscode.window.showWarningMessage('Code Weather: open a folder inside a git repository to get a repo forecast.');
    return;
  }
  ReportPanel.show(reports.get(root), () => void updateRepoItem(true, true));
  if (!reports.has(root)) await updateRepoItem(true);
}

function refreshAll() {
  analyzer.invalidate();
  rootCache.clear();
  lensChanged.fire();
  void updateFileItem();
  void updateRepoItem(true, true);
}

function scheduleRescan() {
  if (rescanTimer) clearTimeout(rescanTimer);
  rescanTimer = setTimeout(() => void updateRepoItem(true, true), 20_000);
}
