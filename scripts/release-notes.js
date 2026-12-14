'use strict';
// Prints the CHANGELOG.md section for a version (default: package.json's), for the GitHub release body.
const fs = require('fs');
const path = require('path');

function notesFor(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^## ${version.replace(/\./g, '\\.')}(?=[:\\s]|$)`).test(l));
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  const title = lines[start].replace(/^## [^:]+:?\s*/, '');
  const body = lines.slice(start + 1, end).join('\n').trim();
  return (title ? `**${title}**\n\n` : '') + body;
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const version = process.argv[2] || require(path.join(root, 'package.json')).version;
  process.stdout.write(notesFor(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version) + '\n');
}

module.exports = { notesFor };
