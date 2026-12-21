// Run: node compact-po.js "path/to/purchase-order/page.js"
const fs = require('fs');
const file = process.argv[2];
if (!file) throw new Error('Give the path of page.js');
const original = fs.readFileSync(file, 'utf8');
let code = original;
if (!code.includes('useCols')) throw new Error('Run apply-po-patch.js first. Nothing changed.');

const set = (re, text) => {
  if (!re.test(code)) throw new Error('Not found: ' + re + ' (nothing changed)');
  code = code.replace(re, () => text);
};

set(/const th = .*;/, "const th = 'border-b border-r border-zinc-300 bg-zinc-100 px-1.5 py-0.5 text-center font-semibold whitespace-nowrap';");
set(/const td = .*;/, "const td = 'h-[22px] max-w-[160px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-r border-zinc-300 px-1.5 py-0.5 align-middle';");
set(/const cellInput = .*;/, "const cellInput = 'h-[19px] w-[72px] border border-zinc-300 bg-white px-1 text-right text-[11px] tabular-nums outline-none focus:border-teal-700 disabled:bg-zinc-50 disabled:text-zinc-500';");
set(/const COL_W = \d+;/, 'const COL_W = 110;');

// remove the CSS version, if added
code = code.replace(/import '\.\/po-excel\.css';\r?\n/, '').replace('po-excel ', '');

// wide columns
code = code.replace(/, cls: 'min-w-\[160px\]'/, '').replace(/, cls: 'min-w-\[220px\][^']*'/, '');

// tooltip for cut-off text
if (!code.includes('title={String(matValue(c, row))}')) {
  set(/<td key=\{c\.key\} style=/, '<td key={c.key} title={String(matValue(c, row))} style=');
}

// compact tables and inputs
code = code.replace(/<table className="[^"]*"/g, (t) => t.replace(/text-\[13px\]|text-xs/, 'border-separate border-spacing-0 text-[11px]'));
code = code.replace(/\$\{td\} w-(28|32|44)/g, '${td}');

fs.writeFileSync(file + '.before-compact', original);
fs.writeFileSync(file, code);
console.log('Done. Backup: ' + file + '.before-compact');