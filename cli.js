// Command-line use:  node cli.js data.csv [--tidy out.csv]   (prints the same plain-language summary as the web page)
const fs = require('fs');
const DQ = require('./src/checker.js');
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node cli.js data.csv [--tidy tidied.csv]'); process.exit(1); }
const text = fs.readFileSync(file, 'utf8');
const r = DQ.analyze(text);
console.log(DQ.plainSummary(r, file));
const i = args.indexOf('--tidy');
if (i >= 0 && args[i + 1]) {
  const c = DQ.clean(text);
  fs.writeFileSync(args[i + 1], c.csv);
  fs.writeFileSync(args[i + 1].replace(/\.csv$/i, '') + '_change_log.csv', DQ.logCSV(c.log));
  console.log(`\nWrote ${args[i + 1]} (${c.cellsChanged} cells changed) and its change log.`);
}
