// Thin git helpers. No `vscode` import, so they can be tested with plain Node.
import { spawn } from 'child_process';
import * as path from 'path';
import type { Churn } from './scoring';

export function runGit(args: string[], cwd: string, stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=off', ...args], {
      cwd,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(Buffer.concat(err).toString('utf8').trim() || `git exited ${code}`));
    });
    if (stdin !== undefined) {
      child.stdin.on('error', () => undefined); // git may exit before reading everything
      child.stdin.end(stdin, 'utf8');
    } else {
      child.stdin.end();
    }
  });
}

export async function repoRoot(cwd: string): Promise<string | undefined> {
  try {
    return path.normalize((await runGit(['rev-parse', '--show-toplevel'], cwd)).trim());
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// File history (per function churn)
//
// `git blame` only sees commits whose lines survived, so a function rewritten
// ten times looks like one commit. Instead we read the file's history once
// (`git log -p -U0`) and trace each function's line range backwards through
// every hunk, like `git log -L` does, but for all functions in one git call.
// ---------------------------------------------------------------------------

export interface Hunk {
  oldStart: number;
  oldLen: number;
  newStart: number;
  newLen: number;
}

export interface HistoryCommit {
  sha: string;
  time: number; // unix seconds
  author: string;
  hunks: Hunk[];
}

const COMMIT_MARK = '\x01';

/** Newest-first history of one file, or undefined if it isn't tracked. */
export async function fileHistory(filePath: string, maxCommits = 500): Promise<HistoryCommit[] | undefined> {
  let raw: string;
  try {
    raw = await runGit(
      [
        'log', '--no-merges', '--follow', `-n${maxCommits}`,
        `--format=${'%x01'}%H%x09%at%x09%an`,
        '-p', '-U0', '--no-color', '--no-ext-diff',
        '--', path.basename(filePath),
      ],
      path.dirname(filePath),
    );
  } catch {
    return undefined;
  }
  const commits = parseHistory(raw);
  return commits.length ? commits : undefined;
}

export function parseHistory(raw: string): HistoryCommit[] {
  const commits: HistoryCommit[] = [];
  let current: HistoryCommit | undefined;
  for (const line of raw.split('\n')) {
    if (line.startsWith(COMMIT_MARK)) {
      const [sha, time, author] = line.slice(1).split('\t');
      current = { sha, time: Number(time), author: author ?? '', hunks: [] };
      commits.push(current);
      continue;
    }
    if (!current || !line.startsWith('@@ ')) continue;
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    current.hunks.push({
      oldStart: Number(m[1]),
      oldLen: m[2] === undefined ? 1 : Number(m[2]),
      newStart: Number(m[3]),
      newLen: m[4] === undefined ? 1 : Number(m[4]),
    });
  }
  return commits;
}

/**
 * Walk history newest → oldest, following a 1-based inclusive line range
 * (in the newest version's coordinates) and collecting commits that touched it.
 */
export function traceRange(
  history: HistoryCommit[],
  startLine: number,
  endLine: number,
  recentDays: number,
  now = Date.now() / 1000,
): Churn {
  const touched: HistoryCommit[] = [];
  let s = startLine;
  let e = endLine;
  for (const commit of history) {
    if (e < s) break; // the range didn't exist before this point
    let hit = false;
    for (const h of commit.hunks) {
      if (h.newLen > 0) {
        if (h.newStart <= e && h.newStart + h.newLen - 1 >= s) hit = true;
      } else if (h.newStart >= s && h.newStart < e) {
        hit = true; // lines deleted from inside the range
      }
    }
    if (hit) touched.push(commit);
    const ns = mapToOld(commit.hunks, s, 'start');
    const ne = mapToOld(commit.hunks, e, 'end');
    s = ns;
    e = ne;
  }

  const cutoff = now - recentDays * 86400;
  return {
    commits: touched.length,
    recentCommits: touched.filter((c) => c.time >= cutoff).length,
    authors: new Set(touched.map((c) => c.author)).size,
    lastChanged: touched.length ? Math.max(...touched.map((c) => c.time)) : undefined,
  };
}

/** Map a line from a commit's new version to its parent's version. */
function mapToOld(hunks: Hunk[], line: number, edge: 'start' | 'end'): number {
  let delta = 0;
  for (const h of hunks) {
    const newEnd = h.newStart + h.newLen - 1;
    // Pure deletions sit *after* line newStart.
    const before = h.newLen === 0 ? h.newStart < line : newEnd < line;
    if (before) {
      delta += h.oldLen - h.newLen;
      continue;
    }
    const inside = h.newLen > 0 && h.newStart <= line && line <= newEnd;
    if (inside) {
      // The line was added/changed here: snap to the edge of the old hunk.
      if (h.oldLen === 0) return edge === 'start' ? h.oldStart + 1 : h.oldStart;
      return edge === 'start' ? h.oldStart : h.oldStart + h.oldLen - 1;
    }
    break; // hunks are ordered; the rest are after `line`
  }
  return line + delta;
}

// ---------------------------------------------------------------------------
// Log (per file, for the repo report)
// ---------------------------------------------------------------------------

export interface FileChurn {
  commits: number;
  recentCommits: number;
  authors: Set<string>;
}

export async function churnByFile(
  root: string,
  windowDays: number,
  recentDays: number,
  now = Date.now() / 1000,
): Promise<Map<string, FileChurn>> {
  const map = new Map<string, FileChurn>();
  let raw: string;
  try {
    raw = await runGit(
      ['log', `--since=${windowDays} days ago`, '--no-merges', '--no-renames', '--format=@@%at\t%an', '--name-only'],
      root,
    );
  } catch {
    return map; // no commits yet, or not a repo
  }
  const cutoff = now - recentDays * 86400;
  let time = 0;
  let author = '';
  for (const line of raw.split('\n')) {
    if (line.startsWith('@@')) {
      const [t, a] = line.slice(2).split('\t');
      time = Number(t);
      author = a ?? '';
      continue;
    }
    const file = line.trim();
    if (!file) continue;
    let entry = map.get(file);
    if (!entry) {
      entry = { commits: 0, recentCommits: 0, authors: new Set() };
      map.set(file, entry);
    }
    entry.commits++;
    if (time >= cutoff) entry.recentCommits++;
    entry.authors.add(author);
  }
  return map;
}

export async function trackedFiles(root: string): Promise<string[]> {
  const raw = await runGit(['ls-files', '-z'], root);
  return raw.split('\0').filter(Boolean);
}
