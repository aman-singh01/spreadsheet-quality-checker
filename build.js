// Inline src/checker.js into the page: one self-contained file, docs/index.html, that works offline.
// Usage: node build.js        (CI runs `node build.js` and fails if docs/index.html is out of date)
const fs = require('fs');
const DQ = require('./src/checker.js');
const pkg = require('./package.json');
const REPO = 'https://github.com/aman-singh01/spreadsheet-quality-checker';
const engine = fs.readFileSync('src/checker.js', 'utf8');
const html = fs.readFileSync('src/index.template.html', 'utf8')
  .replace('/*CHECKER*/', () => engine).replace('/*VERSION*/', pkg.version).replace('/*REPO*/', REPO);
fs.writeFileSync('docs/index.html', html);
fs.writeFileSync('examples/sample_beneficiaries_synthetic.csv', DQ.sampleCSV() + '\n');
console.log('wrote docs/index.html', html.length, 'bytes and examples/sample_beneficiaries_synthetic.csv');
