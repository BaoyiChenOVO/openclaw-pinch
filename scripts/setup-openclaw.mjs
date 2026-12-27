import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = new Set(process.argv.slice(2));
const withExamples = args.has('--with-examples');
const force = args.has('--force');

const workspaceRoot = process.env.OPENCLAW_WORKSPACE || path.join(os.homedir(), '.openclaw', 'workspace');
const skillSrc = path.join(root, 'skills', 'cca-companion');
const skillDst = path.join(workspaceRoot, 'skills', 'cca-companion');
const ccaRoot = process.env.CCA_ROOT || path.join(workspaceRoot, 'cca');
const pluginsSrc = path.join(root, 'examples', 'plugins');
const pluginsDst = path.join(ccaRoot, 'plugins');

function copyDir(src, dst, overwrite = true) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDir(s, d, overwrite);
    } else if (overwrite || !fs.existsSync(d)) {
      fs.copyFileSync(s, d);
    }
  }
}

copyDir(skillSrc, skillDst, true);
console.log(`[setup-openclaw] Installed skill -> ${skillDst}`);

fs.mkdirSync(pluginsDst, { recursive: true });
if (withExamples && fs.existsSync(pluginsSrc)) {
  for (const ent of fs.readdirSync(pluginsSrc, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const s = path.join(pluginsSrc, ent.name);
    const d = path.join(pluginsDst, ent.name);
    if (fs.existsSync(d) && !force) {
      console.log(`[setup-openclaw] Skip existing plugin (use --force to overwrite): ${d}`);
      continue;
    }
    copyDir(s, d, true);
    console.log(`[setup-openclaw] Installed example plugin -> ${d}`);
  }
} else {
  console.log('[setup-openclaw] Tip: pass --with-examples to also install sample plugins into', pluginsDst);
}
