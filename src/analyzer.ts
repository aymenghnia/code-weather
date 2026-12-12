import * as vscode from 'vscode';
import { fileHistory, HistoryCommit, traceRange } from './git';
import {
  analyzeText,
  FunctionMetrics,
  quipFor,
  ScoreResult,
  scoreFunction,
  Weather,
  weatherFor,
} from './scoring';

export interface FunctionForecast {
  name: string;
  range: vscode.Range;
  selectionRange: vscode.Range;
  metrics: FunctionMetrics;
  result: ScoreResult;
  weather: Weather;
  quip: string;
}

const FUNCTION_KINDS = new Set([
  vscode.SymbolKind.Function,
  vscode.SymbolKind.Method,
  vscode.SymbolKind.Constructor,
]);
const MAYBE_FUNCTION_KINDS = new Set([
  vscode.SymbolKind.Variable,
  vscode.SymbolKind.Constant,
  vscode.SymbolKind.Property,
  vscode.SymbolKind.Field,
]);

interface Entry {
  version: number;
  promise: Promise<FunctionForecast[]>;
}

/** Thrown when the language server hasn't produced an outline (yet). */
class NotReady extends Error {}

const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000];

export class Analyzer {
  private cache = new Map<string, Entry>();
  private historyCache = new Map<string, Promise<HistoryCommit[] | undefined>>();
  private retries = new Map<string, { attempt: number; timer?: NodeJS.Timeout }>();

  constructor(
    private readonly log: (msg: string) => void,
    /** Called when a document that had no outline should be asked again. */
    private readonly onRetry: (uri: vscode.Uri) => void,
  ) {}

  invalidate(uri?: vscode.Uri) {
    if (!uri) {
      this.cache.clear();
      this.historyCache.clear();
      return;
    }
    this.cache.delete(uri.toString());
    this.historyCache.delete(uri.toString());
  }

  analyze(doc: vscode.TextDocument): Promise<FunctionForecast[]> {
    const key = doc.uri.toString();
    const hit = this.cache.get(key);
    if (hit && hit.version === doc.version) return hit.promise;
    const promise = this.compute(doc).then(
      (result) => {
        this.retries.delete(key);
        return result;
      },
      (err) => {
        // Don't cache a miss: the next request (or the scheduled retry) asks again.
        if (this.cache.get(key)?.promise === promise) this.cache.delete(key);
        if (err instanceof NotReady) this.scheduleRetry(doc.uri);
        else this.log(`Analysis failed for ${doc.uri.fsPath}: ${err?.stack ?? err}`);
        return [] as FunctionForecast[];
      },
    );
    this.cache.set(key, { version: doc.version, promise });
    return promise;
  }

  /**
   * Right after VS Code starts, language servers (e.g. TypeScript) can take a few
   * seconds to produce an outline. Ask again with backoff instead of giving up.
   */
  private scheduleRetry(uri: vscode.Uri) {
    const key = uri.toString();
    const state = this.retries.get(key) ?? { attempt: 0 };
    if (state.timer || state.attempt >= RETRY_DELAYS_MS.length) return;
    const delay = RETRY_DELAYS_MS[state.attempt];
    state.attempt++;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      this.onRetry(uri);
    }, delay);
    this.retries.set(key, state);
    if (state.attempt === 1) this.log(`No outline yet for ${uri.fsPath}, retrying (language server may still be starting)`);
  }

  dispose() {
    for (const s of this.retries.values()) if (s.timer) clearTimeout(s.timer);
    this.retries.clear();
  }

  private async compute(doc: vscode.TextDocument): Promise<FunctionForecast[]> {
    const symbols = await vscode.commands.executeCommand<
      (vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined
    >('vscode.executeDocumentSymbolProvider', doc.uri);
    if (!symbols?.length) {
      // Empty file / no language support for outlines: nothing to retry.
      if (doc.lineCount < 3) return [];
      throw new NotReady();
    }

    const funcs = collectFunctions(doc, symbols);
    if (!funcs.length) return [];

    const cfg = vscode.workspace.getConfiguration('codeWeather');
    const recentDays = cfg.get<number>('git.recentDays', 30);
    const history = cfg.get<boolean>('git.enabled', true) ? await this.history(doc) : undefined;
    const tabSize = Number(vscode.window.activeTextEditor?.options.tabSize) || 4;

    return funcs.map(({ name, range, selectionRange }) => {
      const text = doc.getText(range);
      const t = analyzeText(text, doc.languageId, tabSize);
      const metrics: FunctionMetrics = {
        complexity: t.complexity,
        lines: t.lines,
        nesting: t.nesting,
        // VS Code lines are 0-based, git's are 1-based.
        churn: history ? traceRange(history, range.start.line + 1, range.end.line + 1, recentDays) : undefined,
      };
      const result = scoreFunction(metrics);
      const weather = weatherFor(result.score);
      return {
        name,
        range,
        selectionRange,
        metrics,
        result,
        weather,
        quip: quipFor(weather.level, `${doc.uri.path}#${name}`),
      };
    });
  }

  private history(doc: vscode.TextDocument): Promise<HistoryCommit[] | undefined> {
    if (doc.uri.scheme !== 'file') return Promise.resolve(undefined);
    // History only changes on commit, so cache per file (cleared on save / window focus).
    const key = doc.uri.toString();
    let p = this.historyCache.get(key);
    if (!p) {
      p = fileHistory(doc.uri.fsPath);
      this.historyCache.set(key, p);
    }
    return p;
  }
}

function collectFunctions(
  doc: vscode.TextDocument,
  symbols: (vscode.DocumentSymbol | vscode.SymbolInformation)[],
): { name: string; range: vscode.Range; selectionRange: vscode.Range }[] {
  const out: { name: string; range: vscode.Range; selectionRange: vscode.Range }[] = [];
  const visit = (s: vscode.DocumentSymbol | vscode.SymbolInformation, parent?: string) => {
    const isDocSymbol = 'children' in s;
    const range = isDocSymbol ? s.range : s.location.range;
    const selectionRange = isDocSymbol ? s.selectionRange : s.location.range;
    const name = parent ? `${parent}.${s.name}` : s.name;
    if (isFunctionLike(doc, s.kind, range)) {
      out.push({ name, range, selectionRange });
    }
    if (isDocSymbol) for (const child of s.children) visit(child, name);
  };
  for (const s of symbols) visit(s);
  return out;
}

function isFunctionLike(doc: vscode.TextDocument, kind: vscode.SymbolKind, range: vscode.Range): boolean {
  if (FUNCTION_KINDS.has(kind)) return true;
  if (!MAYBE_FUNCTION_KINDS.has(kind) || range.end.line - range.start.line < 2) return false;
  // `const handler = async (req) => { ... }` and friends
  const head = doc.lineAt(range.start.line).text;
  return /=>|\bfunction\b|\blambda\b|\bfunc\b|\bfn\b/.test(head);
}

export function describeChurn(f: FunctionForecast): string {
  const c = f.metrics.churn;
  if (!c) return '';
  return `${c.commits} commit${c.commits === 1 ? '' : 's'}`;
}

export function formatAge(unixSeconds?: number): string {
  if (!unixSeconds) return 'never committed';
  const days = Math.floor((Date.now() / 1000 - unixSeconds) / 86400);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

export function breakdownMarkdown(f: FunctionForecast): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`### ${f.weather.icon} ${f.weather.label} — *${f.quip}*\n\n`);
  md.appendMarkdown(`**\`${f.name}\`** · forecast score **${f.result.score}**\n\n`);
  md.appendMarkdown('| Factor | Reading | Points |\n|---|---|---:|\n');
  for (const p of f.result.parts) {
    md.appendMarkdown(`| ${p.label} | ${p.detail} | ${p.points ? `+${p.points}` : '0'} |\n`);
  }
  const c = f.metrics.churn;
  if (c) {
    md.appendMarkdown(`\nLast changed ${formatAge(c.lastChanged)}\n`);
  } else {
    md.appendMarkdown('\n*No git history for this file: forecast uses code shape only.*\n');
  }
  md.appendMarkdown('\n☀️ < 10 · 🌤️ < 25 · ⛅ < 45 · 🌧️ < 70 · ⛈️ 70+');
  return md;
}
