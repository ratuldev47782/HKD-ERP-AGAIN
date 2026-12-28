// Run from the project root (the folder with backend/ and frontend/):  node apply-fix.js
// Keep bulk-fix.txt next to this file. Nothing is written unless every change matches.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const patch = fs.readFileSync(path.join(__dirname, 'bulk-fix.txt'), 'utf8').replace(/\r/g, '');
const blocks = [...patch.matchAll(/^@@FILE (.+)\n@@FIND\n([\s\S]*?)\n@@REPLACE\n([\s\S]*?)\n@@END$/gm)];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const original = new Map();
const changed = new Map();
const problems = [];

blocks.forEach(([, file, find, replace], i) => {
  if (!changed.has(file)) {
    if (!fs.existsSync(file)) return problems.push(`Change ${i + 1}: file not found: ${file}`);
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('bookedUsedQty')) problems.push(`${file}: the fix looks already applied.`);
    original.set(file, text);
    changed.set(file, text);
  }
  const re = new RegExp(find.trim().split(/\s+/).map(esc).join('\\s+'), 'g');
  const count = (changed.get(file).match(re) || []).length;
  if (count !== 1) return problems.push(`Change ${i + 1} in ${file}: expected 1 match, found ${count}: ${find.trim().split('\n')[0]}`);
  changed.set(file, changed.get(file).replace(re, () => replace.trim()));
});

if (!blocks.length) problems.push('No changes found in bulk-fix.txt');
if (problems.length) {
  console.error('NOTHING WAS CHANGED.\n' + problems.join('\n'));
  process.exit(1);
}
for (const [file, text] of changed) {
  const backup = path.join('fix-backup', file);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, original.get(file));
  fs.writeFileSync(file, text);
  if (file.startsWith('backend/')) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  console.log('Updated', file);
}
console.log(`Done: ${blocks.length} changes. Old files are in fix-backup/.`);