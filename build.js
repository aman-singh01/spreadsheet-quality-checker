// Inline src/checker.js into the page: one self-contained file, docs/index.html, that works offline.
// Usage: node build.js
const fs = require('fs');
const DQ = require('./src/checker.js');
const engine = fs.readFileSync('src/checker.js', 'utf8');
const html = fs.readFileSync('src/index.template.html', 'utf8').replace('/*CHECKER*/', () => engine);
fs.writeFileSync('docs/index.html', html);
fs.writeFileSync('examples/sample_beneficiaries_synthetic.csv', DQ.sampleCSV() + '\n');
console.log('wrote docs/index.html', html.length, 'bytes and examples/sample_beneficiaries_synthetic.csv');
