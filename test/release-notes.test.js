'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { notesFor } = require('../scripts/release-notes');

test('release notes come from the CHANGELOG section for the version', () => {
  const md = '# Changelog\n\n## 1.2.0: Big one\n\n- a\n- b\n\n## 1.1.0\n\n- c\n';
  assert.strictEqual(notesFor(md, '1.2.0'), '**Big one**\n\n- a\n- b');
  assert.strictEqual(notesFor(md, '1.1.0'), '- c');
  assert.strictEqual(notesFor(md, '1.1'), '');
});

test('the current version has a CHANGELOG section', () => {
  const root = path.join(__dirname, '..');
  const { version } = require('../package.json');
  assert.ok(notesFor(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version).length > 10, `add a "## ${version}" section to CHANGELOG.md`);
});
