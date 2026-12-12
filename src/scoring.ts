// Pure scoring logic: no `vscode` import, so it can be unit-tested with plain Node.

export type Level = 'sunny' | 'fair' | 'cloudy' | 'rain' | 'storm';

export interface Weather {
  level: Level;
  icon: string;
  label: string;
  rank: number;
  color: string;
}

export const WEATHER: Weather[] = [
  { level: 'sunny', icon: '☀️', label: 'Sunny', rank: 0, color: '#F5B700' },
  { level: 'fair', icon: '🌤️', label: 'Fair', rank: 1, color: '#8BC34A' },
  { level: 'cloudy', icon: '⛅', label: 'Cloudy', rank: 2, color: '#90A4AE' },
  { level: 'rain', icon: '🌧️', label: 'Rain', rank: 3, color: '#4A90D9' },
  { level: 'storm', icon: '⛈️', label: 'Storm', rank: 4, color: '#7E57C2' },
];

/** Score at which each level (after sunny) begins. */
export const THRESHOLDS = [10, 25, 45, 70];

export function weatherFor(score: number): Weather {
  let i = 0;
  while (i < THRESHOLDS.length && score >= THRESHOLDS[i]) i++;
  return WEATHER[i];
}

export function weatherByLevel(level: Level): Weather {
  return WEATHER.find((w) => w.level === level) ?? WEATHER[0];
}

// ---------------------------------------------------------------------------
// Text analysis
// ---------------------------------------------------------------------------

const HASH_COMMENT_LANGS = new Set([
  'python', 'ruby', 'shellscript', 'perl', 'r', 'yaml', 'coffeescript',
  'powershell', 'elixir', 'julia', 'makefile', 'nim', 'crystal',
]);
const WORD_LOGIC_LANGS = new Set(['python', 'ruby', 'perl', 'lua', 'nim', 'crystal', 'elixir']);
const TERNARY_LANGS = new Set([
  'javascript', 'typescript', 'javascriptreact', 'typescriptreact', 'java', 'c', 'cpp',
  'csharp', 'php', 'dart', 'objective-c', 'objective-cpp', 'groovy', 'scala', 'vue', 'svelte',
]);

/**
 * Blank out comments and string contents (keeping newlines, so line numbers survive).
 * Deliberately simple and language-agnostic: good enough for counting branches.
 */
export function stripCommentsAndStrings(text: string, languageId: string): string {
  const hash = HASH_COMMENT_LANGS.has(languageId);
  const slash = !hash;
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];

    // Triple-quoted strings (Python docstrings, Kotlin/Swift raw strings, etc.)
    if ((c === '"' || c === "'") && next === c && text[i + 2] === c) {
      const end = text.indexOf(c + c + c, i + 3);
      const stop = end === -1 ? n : end + 3;
      out.push(blank(text.slice(i, stop)));
      i = stop;
      continue;
    }
    if (slash && c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      out.push(blank(text.slice(i, stop)));
      i = stop;
      continue;
    }
    if (slash && c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out.push(blank(text.slice(i, stop)));
      i = stop;
      continue;
    }
    if (hash && c === '#') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      out.push(blank(text.slice(i, stop)));
      i = stop;
      continue;
    }
    if (c === '`') {
      const end = findClose(text, i, '`', true);
      out.push('`' + blank(text.slice(i + 1, end)) + (end < n ? '`' : ''));
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      // Single-line strings only: a lone quote (Rust lifetimes, "don't" in odd places)
      // with no closing partner on the same line is left untouched.
      const end = findClose(text, i, c, false);
      if (end === -1) {
        out.push(c);
        i++;
        continue;
      }
      out.push(c + blank(text.slice(i + 1, end)) + c);
      i = end + 1;
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join('');
}

function findClose(text: string, start: number, quote: string, multiline: boolean): number {
  for (let j = start + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === quote) return j;
    if (ch === '\n' && !multiline) return -1;
  }
  return multiline ? text.length : -1;
}

const BRANCH_KEYWORDS =
  /\b(if|elif|elsif|for|foreach|while|case|catch|except|rescue|when|guard|unless|until)\b/g;

/** Count decision points (cyclomatic-style) in already-stripped text. */
export function countBranches(clean: string, languageId: string): number {
  let count = (clean.match(BRANCH_KEYWORDS) ?? []).length;
  count += (clean.match(/&&|\|\|/g) ?? []).length;
  if (WORD_LOGIC_LANGS.has(languageId)) {
    count += (clean.match(/\b(and|or)\b/g) ?? []).length;
  }
  if (TERNARY_LANGS.has(languageId)) {
    // `a ? b : c` — but not `?.`, `??`, `x?: T`, `<?>`, `foo()?;`
    count += (clean.match(/(?<!\?)\?(?![?.:;,)>\]])/g) ?? []).length;
  }
  return count;
}

/** Deepest indentation inside a block, relative to its first line (body = depth 1). */
export function maxNesting(lines: string[], tabSize = 4): number {
  const indents: number[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let w = 0;
    for (const ch of line) {
      if (ch === ' ') w++;
      else if (ch === '\t') w += tabSize;
      else break;
    }
    indents.push(w);
  }
  if (indents.length < 2) return 0;
  const base = indents[0];
  const deltas = indents.map((w) => w - base).filter((d) => d > 0);
  if (!deltas.length) return 0;
  const unit = Math.max(2, Math.min(...deltas));
  return Math.max(...deltas.map((d) => Math.floor(d / unit)));
}

export function countCodeLines(text: string): number {
  let lines = 0;
  for (const line of text.split('\n')) if (line.trim()) lines++;
  return lines;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

export interface Churn {
  commits: number;
  recentCommits: number;
  authors: number;
  lastChanged?: number; // unix seconds
}

export interface FunctionMetrics {
  complexity: number;
  lines: number;
  nesting: number;
  churn?: Churn;
}

export interface ScorePart {
  label: string;
  points: number;
  detail: string;
}

export interface ScoreResult {
  score: number;
  parts: ScorePart[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

export function scoreFunction(m: FunctionMetrics): ScoreResult {
  const parts: ScorePart[] = [];
  parts.push({
    label: 'Complexity',
    points: clamp((m.complexity - 5) * 2, 0, 40),
    detail: `${m.complexity} decision points`,
  });
  parts.push({
    label: 'Length',
    points: clamp((m.lines - 40) / 6, 0, 20),
    detail: `${m.lines} lines of code`,
  });
  parts.push({
    label: 'Nesting',
    points: clamp((m.nesting - 3) * 5, 0, 15),
    detail: `${m.nesting} levels deep`,
  });
  if (m.churn) {
    const c = m.churn;
    parts.push({
      label: 'Churn',
      points: clamp((c.commits - 3) * 2.5, 0, 20),
      detail: `${c.commits} commit${c.commits === 1 ? '' : 's'} changed this function`,
    });
    parts.push({
      label: 'Recent activity',
      points: clamp(c.recentCommits * 3, 0, 15),
      detail: `${c.recentCommits} recent commit${c.recentCommits === 1 ? '' : 's'}`,
    });
    parts.push({
      label: 'Many hands',
      points: c.authors > 3 ? clamp((c.authors - 3) * 2, 0, 8) : 0,
      detail: `${c.authors} author${c.authors === 1 ? '' : 's'}`,
    });
  }
  for (const p of parts) p.points = round1(p.points);
  const score = round1(parts.reduce((s, p) => s + p.points, 0));
  return { score, parts };
}

export interface FileMetrics {
  branches: number;
  lines: number;
  commits: number;
  recentCommits: number;
  authors: number;
}

/** File-level "hotspot" score for the repo report: branch density, size, churn. */
export function scoreFile(m: FileMetrics): ScoreResult {
  const density = m.lines ? (m.branches / m.lines) * 100 : 0;
  const parts: ScorePart[] = [
    {
      label: 'Branch density',
      points: clamp((density - 8) * 2, 0, 35),
      detail: `${round1(density)} decisions per 100 lines`,
    },
    { label: 'Size', points: clamp((m.lines - 300) / 40, 0, 20), detail: `${m.lines} lines of code` },
    { label: 'Churn', points: clamp((m.commits - 5) * 1.5, 0, 25), detail: `${m.commits} commits` },
    {
      label: 'Recent activity',
      points: clamp(m.recentCommits * 2, 0, 15),
      detail: `${m.recentCommits} recent commits`,
    },
    {
      label: 'Many hands',
      points: m.authors > 4 ? clamp((m.authors - 4) * 2, 0, 8) : 0,
      detail: `${m.authors} authors`,
    },
  ];
  for (const p of parts) p.points = round1(p.points);
  return { score: round1(parts.reduce((s, p) => s + p.points, 0)), parts };
}

// ---------------------------------------------------------------------------
// Forecast copy
// ---------------------------------------------------------------------------

const QUIPS: Record<Level, string[]> = {
  sunny: [
    'Clear skies. Ship it.',
    'Not a cloud in sight.',
    'Perfect coding weather.',
    'Sunglasses recommended.',
  ],
  fair: [
    'Mostly sunny, light breeze.',
    'A few clouds, nothing to worry about.',
    'Pleasant with a chance of nitpicks.',
    'Good day for a small refactor.',
  ],
  cloudy: [
    'Overcast. Keep an umbrella nearby.',
    'Clouds gathering on the horizon.',
    'Visibility reduced. Read carefully.',
    'Grey skies. Tests would be nice.',
  ],
  rain: [
    'Showers expected. Bring tests.',
    'Steady rain. Refactor advisory in effect.',
    'Slippery when edited.',
    'Wet. Proceed with a reviewer.',
  ],
  storm: [
    'Nobody touch this.',
    'Severe weather warning: here be dragons.',
    'Thunder and merge conflicts likely.',
    'Shelter in place. Call a senior.',
  ],
};

const REPO_HEADLINES: Record<Level, string[]> = {
  sunny: ['Clear skies across the codebase', 'Sunny with a 0% chance of regressions'],
  fair: ['Mostly sunny with scattered TODOs', 'Fair weather, light refactors possible'],
  cloudy: ['Cloudy with a chance of merge conflicts', 'Overcast, scattered tech debt'],
  rain: ['Rain bands moving across the repo', 'Showers of bugs, bring an umbrella'],
  storm: ['Severe storm warning for this repo', 'Tornado watch: legacy code active'],
};

/** Stable pick so a function's quip doesn't change on every refresh. */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function quipFor(level: Level, seed: string): string {
  const list = QUIPS[level];
  return list[hashString(seed) % list.length];
}

export function headlineFor(level: Level, seed: string): string {
  const list = REPO_HEADLINES[level];
  return list[hashString(seed) % list.length];
}

// ---------------------------------------------------------------------------
// Convenience: analyse a chunk of source text in one go
// ---------------------------------------------------------------------------

export interface TextMetrics {
  complexity: number;
  branches: number;
  lines: number;
  nesting: number;
}

export function analyzeText(text: string, languageId: string, tabSize = 4): TextMetrics {
  const clean = stripCommentsAndStrings(text, languageId);
  const branches = countBranches(clean, languageId);
  return {
    branches,
    complexity: 1 + branches,
    lines: countCodeLines(clean),
    nesting: maxNesting(clean.split('\n'), tabSize),
  };
}
