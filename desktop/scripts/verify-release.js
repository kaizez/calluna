'use strict';

// Checks dist/ before a manual GitHub Release upload. Reads files only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveFeed } = require('../updater/feed');

function verifyRelease(dist, pkg) {
  const problems = [];
  const { version } = pkg;
  const setup = `Calluna-Setup-${version}.exe`;
  const required = [setup, `${setup}.blockmap`, `Calluna-Portable-${version}.exe`, 'latest.yml'];
  if (!resolveFeed(pkg)) problems.push('No GitHub repository is configured, so installed apps will not look for updates.');
  const missing = required.filter((name) => !fs.existsSync(path.join(dist, name)));
  problems.push(...missing.map((name) => `Missing ${name}`));
  if (missing.length) return { problems, required };
  const latest = fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8');
  const field = (name) => new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+)`, 'm').exec(latest)?.[1].trim();
  if (field('version') !== version) problems.push(`latest.yml is not for version ${version}`);
  if (field('path') !== setup) problems.push(`latest.yml does not point at ${setup}`);
  const sha512 = crypto.createHash('sha512').update(fs.readFileSync(path.join(dist, setup))).digest('base64');
  if (field('sha512') !== sha512) problems.push(`latest.yml sha512 does not match ${setup}`);
  return { problems, required };
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const { problems, required } = verifyRelease(path.join(root, 'dist'), require('../package.json'));
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`release files ok, upload:\n${required.map((name) => `  dist/${name}`).join('\n')}`);
}

module.exports = { verifyRelease };
