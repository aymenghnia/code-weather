const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const s = require('../out/scoring');
const git = require('../out/git');
const { scanRepo } = require('../out/repo');

test('comments and strings do not count as branches', () => {
  const code = `
  // if this were real, for sure
  const msg = "if (a && b) while";
  /* case catch || */
  if (x && y) { return a ? b : c; }`;
  const m = s.analyzeText(code, 'typescript');
  assert.strictEqual(m.branches, 3); // if, &&, ?
});

test('TypeScript optional syntax is not counted as ternary', () => {
  const code = 'function f(a?: number, b = c?.d ?? e) { return x!; }';
  assert.strictEqual(s.analyzeText(code, 'typescript').branches, 0);
});

test('python: hash comments, docstrings, and/or', () => {
  const code = `def f(a, b):
    """if for while"""
    # if not counted
    if a and b or c:
        return [x for x in a]
    return b // 2`;
  const m = s.analyzeText(code, 'python');
  assert.strictEqual(m.branches, 4); // if, and, or, for
});

test('rust lifetimes do not swallow code', () => {
  const code = "fn f<'a>(x: &'a str) -> bool { if x.is_empty() { return true } false }";
  assert.strictEqual(s.analyzeText(code, 'rust').branches, 1);
});

test('nesting depth', () => {
  const lines = ['function f() {', '  if (a) {', '    for (;;) {', '      x();', '    }', '  }', '}'];
  assert.strictEqual(s.maxNesting(lines), 3);
});

test('weather thresholds', () => {
  assert.strictEqual(s.weatherFor(0).level, 'sunny');
  assert.strictEqual(s.weatherFor(10).level, 'fair');
  assert.strictEqual(s.weatherFor(30).level, 'cloudy');
  assert.strictEqual(s.weatherFor(50).level, 'rain');
  assert.strictEqual(s.weatherFor(99).level, 'storm');
});

test('a small clean function is sunny, a churny monster is a storm', () => {
  const clean = s.scoreFunction({ complexity: 2, lines: 8, nesting: 1 });
  assert.strictEqual(s.weatherFor(clean.score).level, 'sunny');
  const monster = s.scoreFunction({
    complexity: 30,
    lines: 160,
    nesting: 6,
    churn: { commits: 14, recentCommits: 4, authors: 6 },
  });
  assert.strictEqual(s.weatherFor(monster.score).level, 'storm');
});

test('quips are stable per seed', () => {
  assert.strictEqual(s.quipFor('storm', 'a.ts#run'), s.quipFor('storm', 'a.ts#run'));
});

test('blame, churn and repo scan on a real git repo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-weather-'));
  const g = (...args) =>
    execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', ...args], { cwd: dir });
  g('init', '-q');
  const file = path.join(dir, 'hot.js');
  for (let i = 0; i < 8; i++) {
    const body = Array.from({ length: 12 }, (_, k) => `  if (a${k} && b${k}) { x${k}(${i}); }`).join('\n');
    fs.writeFileSync(file, `function hot(a) {\n${body}\n}\n\nfunction calm() {\n  return 1;\n}\n`);
    g('add', '.');
    g('commit', '-q', '-m', `edit ${i}`);
  }
  fs.writeFileSync(path.join(dir, 'calm.py'), 'def ok():\n    return 1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'calm');

  const history = await git.fileHistory(file);
  assert.strictEqual(history.length, 8);
  const hot = git.traceRange(history, 1, 14, 30); // function hot() spans lines 1-14
  assert.strictEqual(hot.commits, 8, 'every rewrite of hot() counts');
  assert.strictEqual(hot.authors, 1);
  const calm = git.traceRange(history, 16, 18, 30); // function calm()
  assert.strictEqual(calm.commits, 1, 'calm() only changed when it was created');

  // Lines inserted above shift everything down: tracing must follow the shift.
  fs.writeFileSync(file, '// header\n// header\n// header\n' + fs.readFileSync(file, 'utf8'));
  g('commit', '-qam', 'add header');
  const shifted = await git.fileHistory(file);
  assert.strictEqual(git.traceRange(shifted, 4, 17, 30).commits, 8, 'hot() after shift');
  assert.strictEqual(git.traceRange(shifted, 19, 21, 30).commits, 1, 'calm() after shift');
  assert.strictEqual(git.traceRange(shifted, 1, 3, 30).commits, 1, 'header');

  // Untracked file → undefined, no throw.
  fs.writeFileSync(path.join(dir, 'new.js'), 'x');
  assert.strictEqual(await git.fileHistory(path.join(dir, 'new.js')), undefined);

  const report = await scanRepo(dir, { windowDays: 180, recentDays: 30, maxFiles: 100 });
  assert.strictEqual(report.scannedFiles, 2);
  assert.strictEqual(report.files[0].path, 'hot.js');
  assert.strictEqual(report.files[0].commits, 9); // 8 edits + header
  assert.ok(report.files[0].result.score > report.files[1].result.score);
  console.log(`  repo: ${report.weather.icon} ${report.headline} (score ${report.score})`);
  for (const f of report.files) console.log(`  ${f.weather.icon} ${f.path} score ${f.result.score}`);

  fs.rmSync(dir, { recursive: true, force: true });
});
