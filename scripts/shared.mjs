#!/usr/bin/env node
/**
 * The CrawfishDimple code RCPortal runs (PHMSA data, data explorer, Word/PDF engine) – one codebase, not a copy.
 *
 *   fetch  sparse-clone CrawfishDimple at the commit pinned in shared/crawfishdimple.json into shared/crawfishdimple
 *          (only the paths listed there: no reference data). CRAWFISHDIMPLE_DIR=<local clone> copies from a local
 *          checkout instead (development). SHARED_REPO_TOKEN (CI) authenticates the clone of the private repository.
 *   build  transpile CrawfishDimple's server TypeScript to shared/crawfishdimple/server/dist (esbuild, one file per
 *          module, no bundling: RCPortal's resolve hook swaps three of its modules – server/src/phmsa/cdHook.ts).
 *   check  compare CrawfishDimple's server dependency versions with RCPortal's (both run in one process).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIN = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'crawfishdimple.json'), 'utf8'));
const DEST = path.join(ROOT, 'shared', 'crawfishdimple');
const git = (args, cwd = DEST) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}

/** "dir/name_*.zip" → the matching files of a local checkout (sparse checkout does this itself for git). */
function expand(root, p) {
  if (!p.includes('*')) return [p];
  const dir = path.dirname(p);
  const re = new RegExp('^' + path.basename(p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  return fs.existsSync(path.join(root, dir)) ? fs.readdirSync(path.join(root, dir)).filter((f) => re.test(f)).map((f) => `${dir}/${f}`) : [];
}

function fetchShared() {
  const local = process.env.CRAWFISHDIMPLE_DIR;
  fs.rmSync(DEST, { recursive: true, force: true });
  if (local) {
    const head = git(['rev-parse', 'HEAD'], local);
    if (head !== PIN.commit) console.warn(`[shared] ${local} is at ${head}, the pinned commit is ${PIN.commit}`);
    for (const p of PIN.paths.flatMap((x) => expand(local, x))) {
      const src = path.join(local, p);
      if (!fs.existsSync(src)) continue;
      if (fs.statSync(src).isDirectory()) copyDir(src, path.join(DEST, p)); else { fs.mkdirSync(path.dirname(path.join(DEST, p)), { recursive: true }); fs.copyFileSync(src, path.join(DEST, p)); }
    }
    fs.writeFileSync(path.join(DEST, 'COMMIT'), head + '\n');
    console.log(`[shared] copied CrawfishDimple ${head} from ${local}`);
    return;
  }
  const token = process.env.SHARED_REPO_TOKEN;
  const url = token ? PIN.repository.replace('https://', `https://x-access-token:${token}@`) : PIN.repository;
  fs.mkdirSync(DEST, { recursive: true });
  git(['init', '-q']);
  git(['remote', 'add', 'origin', url]);
  git(['config', 'core.sparseCheckout', 'true']);
  git(['sparse-checkout', 'set', '--no-cone', ...PIN.paths.map((p) => `/${p}`)]);
  git(['fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', PIN.commit]);
  git(['checkout', '-q', 'FETCH_HEAD']);
  fs.rmSync(path.join(DEST, '.git'), { recursive: true, force: true }); // no credentials left behind
  fs.writeFileSync(path.join(DEST, 'COMMIT'), PIN.commit + '\n');
  console.log(`[shared] fetched CrawfishDimple ${PIN.commit}`);
}

async function build() {
  const src = path.join(DEST, 'server', 'src');
  if (!fs.existsSync(src)) throw new Error('shared/crawfishdimple is missing: run "npm run shared:fetch" first');
  const { transform } = await import('esbuild');
  const out = path.join(DEST, 'server', 'dist');
  fs.rmSync(out, { recursive: true, force: true });
  let n = 0;
  const walk = async (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const a = path.join(dir, e.name);
      const rel = path.relative(src, a);
      if (e.isDirectory()) { await walk(a); continue; }
      const target = path.join(out, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) {
        const r = await transform(fs.readFileSync(a, 'utf8'), { loader: 'ts', format: 'esm', target: 'es2022', platform: 'node', sourcefile: a, sourcemap: 'inline' });
        fs.writeFileSync(target.replace(/\.ts$/, '.js'), r.code);
        n++;
      } else if (!e.name.endsWith('.d.ts')) fs.copyFileSync(a, target);
    }
  };
  await walk(src);
  // Node treats the .js files as ES modules only inside a "type": "module" package
  fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ type: 'module', private: true }, null, 1));
  console.log(`[shared] transpiled ${n} CrawfishDimple server modules to ${path.relative(ROOT, out)}`);
}

function check() {
  const cd = JSON.parse(fs.readFileSync(path.join(DEST, 'server', 'package.json'), 'utf8'));
  const rp = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'package.json'), 'utf8'));
  const major = (v) => String(v || '').replace(/^[^\d]*/, '').split('.')[0];
  const problems = [];
  // used only by CrawfishDimple modules RCPortal does not load (its app.ts / sign-in)
  const notLoaded = new Set(['cookie-session']);
  for (const [name, v] of Object.entries(cd.dependencies || {})) {
    if (notLoaded.has(name)) continue;
    const mine = rp.dependencies?.[name];
    if (!mine) problems.push(`${name}: used by CrawfishDimple (${v}) but not a dependency of RCPortal's server`);
    else if (major(mine) !== major(v)) problems.push(`${name}: CrawfishDimple ${v}, RCPortal ${mine} (different major version)`);
  }
  if (problems.length) { console.error('[shared] dependency differences:\n  ' + problems.join('\n  ')); process.exitCode = 1; }
  else console.log('[shared] RCPortal provides every CrawfishDimple server dependency at the same major version');
}

const cmd = process.argv[2];
if (cmd === 'fetch') fetchShared();
else if (cmd === 'build') await build();
else if (cmd === 'check') check();
else { console.error('usage: shared.mjs fetch|build|check'); process.exit(2); }
