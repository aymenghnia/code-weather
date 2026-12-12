// Repo-wide forecast. No `vscode` import, so it can be tested with plain Node.
import { promises as fs } from 'fs';
import * as path from 'path';
import { churnByFile, trackedFiles } from './git';
import { analyzeText, headlineFor, Level, scoreFile, ScoreResult, Weather, weatherFor, WEATHER } from './scoring';

const EXT_LANG: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescriptreact', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript',
  '.vue': 'vue', '.svelte': 'svelte',
  '.py': 'python', '.rb': 'ruby', '.php': 'php', '.go': 'go', '.rs': 'rust',
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.scala': 'scala', '.groovy': 'groovy',
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp',
  '.cs': 'csharp', '.swift': 'swift', '.m': 'objective-c', '.mm': 'objective-cpp',
  '.dart': 'dart', '.lua': 'lua', '.pl': 'perl', '.r': 'r', '.jl': 'julia',
  '.ex': 'elixir', '.exs': 'elixir', '.sh': 'shellscript', '.bash': 'shellscript',
  '.ps1': 'powershell', '.zig': 'zig', '.nim': 'nim', '.cr': 'crystal',
};

const SKIP_PATH = /(^|\/)(node_modules|vendor|dist|build|out|target|\.next|coverage|__generated__)\/|\.min\.|\.d\.ts$|\.lock$/;
const MAX_FILE_BYTES = 512 * 1024;

export function languageForPath(p: string): string | undefined {
  return EXT_LANG[path.extname(p).toLowerCase()];
}

export interface FileForecast {
  path: string; // relative to repo root, forward slashes
  lines: number;
  branches: number;
  commits: number;
  recentCommits: number;
  authors: number;
  result: ScoreResult;
  weather: Weather;
}

export interface RepoReport {
  root: string;
  name: string;
  score: number;
  weather: Weather;
  headline: string;
  files: FileForecast[]; // sorted, stormiest first
  counts: Record<Level, number>;
  scannedFiles: number;
  skippedFiles: number;
  totalLines: number;
  windowDays: number;
  generatedAt: number;
}

export interface ScanOptions {
  windowDays: number;
  recentDays: number;
  maxFiles: number;
  isCancelled?: () => boolean;
}

export async function scanRepo(root: string, opts: ScanOptions): Promise<RepoReport> {
  const [tracked, churn] = await Promise.all([
    trackedFiles(root),
    churnByFile(root, opts.windowDays, opts.recentDays),
  ]);

  const candidates = tracked.filter((f) => languageForPath(f) && !SKIP_PATH.test(f));
  // Most-churned files first, so the cap never drops the interesting ones.
  candidates.sort((a, b) => (churn.get(b)?.commits ?? 0) - (churn.get(a)?.commits ?? 0));
  const selected = candidates.slice(0, opts.maxFiles);

  const files: FileForecast[] = [];
  const queue = [...selected];
  const worker = async () => {
    for (;;) {
      if (opts.isCancelled?.()) return;
      const rel = queue.shift();
      if (rel === undefined) return;
      const abs = path.join(root, rel);
      try {
        const stat = await fs.stat(abs);
        if (stat.size > MAX_FILE_BYTES) continue;
        const text = (await fs.readFile(abs, 'utf8')).replace(/\r\n/g, '\n');
        const m = analyzeText(text, languageForPath(rel)!);
        const c = churn.get(rel);
        const metrics = {
          branches: m.branches,
          lines: m.lines,
          commits: c?.commits ?? 0,
          recentCommits: c?.recentCommits ?? 0,
          authors: c?.authors.size ?? 0,
        };
        const result = scoreFile(metrics);
        files.push({ path: rel, ...metrics, result, weather: weatherFor(result.score) });
      } catch {
        // deleted / unreadable: skip
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));

  files.sort((a, b) => b.result.score - a.result.score);

  const counts = Object.fromEntries(WEATHER.map((w) => [w.level, 0])) as Record<Level, number>;
  let weighted = 0;
  let totalLines = 0;
  for (const f of files) {
    counts[f.weather.level]++;
    weighted += f.result.score * f.lines;
    totalLines += f.lines;
  }
  // Size-weighted average, nudged up by how much of the repo is actively stormy:
  // one huge storm shouldn't hide behind a thousand tiny sunny files.
  const average = totalLines ? weighted / totalLines : 0;
  const severeShare = files.length ? (counts.rain + counts.storm) / files.length : 0;
  const score = Math.round((average + severeShare * 40) * 10) / 10;
  const weather = weatherFor(score);
  const name = path.basename(root);

  return {
    root,
    name,
    score,
    weather,
    headline: headlineFor(weather.level, name),
    files,
    counts,
    scannedFiles: files.length,
    skippedFiles: candidates.length - files.length,
    totalLines,
    windowDays: opts.windowDays,
    generatedAt: Date.now(),
  };
}
