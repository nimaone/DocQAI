const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('data/docqai.sqlite3');
const rows = db.prepare('SELECT settings_json FROM settings').all();
for (const r of rows) {
  const s = JSON.parse(r.settings_json);
  const keys = Object.keys(s).sort();
  for (const k of keys) {
    let v = s[k];
    if (typeof v === 'object' && v !== null) v = JSON.stringify(v).slice(0, 80);
    console.log(k, '=', v);
  }
}
