const fs = require('fs');
const file = 'app/(Development-Pages)/purchase-order/page.js';

const helper = (function () {/*
const PO_VIEW = {
  list: ['styleNo', 'modelCode', 'supplier', 'season', 'articleCode', 'category', 'materialName', 'materialColorName', 'unit', 'countryOrigin'].map((k) => MAT_COLS.find((c) => c.key === k)),
  cols: { pin: [] },
};

function useClickFreeze() {
  const [pins, setPins] = useState([]);
  useEffect(() => {
    try { setPins(JSON.parse(localStorage.getItem('po-click-pins')) || []); } catch {}
  }, []);

  useEffect(() => {
    const toggle = (label) => {
      const next = pins.includes(label) ? pins.filter((p) => p !== label) : [...pins, label];
      setPins(next);
      try { localStorage.setItem('po-click-pins', JSON.stringify(next)); } catch {}
    };
    document.querySelectorAll('table[data-freeze]').forEach((table) => {
      const head = table.tHead.rows[0];
      const count = head.cells.length;
      const rows = [...table.rows].filter((row) => row.cells.length === count);
      rows.forEach((row) => [...row.cells].forEach((c, i) => { if (c.dataset.col === undefined) c.dataset.col = i; }));

      const names = [];
      [...head.cells].forEach((c) => { names[c.dataset.col] = c.textContent.trim(); });
      const rank = (c) => (names[c.dataset.col] === 'Select' ? 0 : pins.includes(names[c.dataset.col]) ? 1 : 2);

      rows.forEach((row) => {
        [...row.cells]
          .sort((a, b) => rank(a) - rank(b) || a.dataset.col - b.dataset.col)
          .forEach((c) => row.appendChild(c));
      });

      const lefts = [];
      let left = 0;
      [...head.cells].forEach((c) => {
        if (rank(c) < 2) { lefts[c.dataset.col] = left; left += c.offsetWidth; }
      });

      rows.forEach((row) => [...row.cells].forEach((cell) => {
        const name = names[cell.dataset.col];
        const isHead = cell.tagName === 'TH';
        const on = rank(cell) < 2;
        if (isHead && name !== 'Select') {
          cell.style.cursor = 'pointer';
          cell.onclick = () => toggle(name);
        }
        cell.style.position = on ? 'sticky' : '';
        cell.style.left = on ? `${lefts[cell.dataset.col]}px` : '';
        cell.style.zIndex = on ? (isHead ? '20' : '1') : '';
        cell.style.backgroundColor = rank(cell) === 1 ? (isHead ? '#99f6e4' : '#f0fdfa') : '';
      }));
    });
  });
}
*/}).toString().split('/*')[1].split('*/')[0].trim();

let code = fs.readFileSync(file, 'utf8');
fs.writeFileSync(file + '.final.bak', code);

code = code
  .replace(/(const EXTRA_COLS|const PO_VIEW|function useClickFreeze)[\s\S]*?(?=function PurchaseOrders\()/, '')
  .replace(/\s*\{extra\.picker\}/g, '')
  .replace(/\s*<FieldPicker view=\{view\} \/>/g, '');

const edit = (find, make) => {
  if (!find.test(code)) {
    console.log('পাওয়া যায়নি: ' + find);
    process.exit(1);
  }
  code = code.replace(find, make);
};

edit(/function PurchaseOrders\(/, (m) => helper + '\n\n' + m);
edit(
  /const view = (useCols\(\)|PO_VIEW);(\s*(const extra = useExtraFreeze\(.*\);|useClickFreeze\(\);))*/,
  () => 'const view = PO_VIEW;\n  useClickFreeze();'
);
if (!code.includes('data-freeze="form"')) edit(/max-h-\[65vh\] overflow-auto[^>]*>\s*<table/, (m) => m + ' data-freeze="form"');
if (!code.includes('data-freeze="list"')) edit(/overflow-auto rounded-md border border-zinc-300 bg-white">\s*<table/, (m) => m + ' data-freeze="list"');

fs.writeFileSync(file, code);
console.log('Done');