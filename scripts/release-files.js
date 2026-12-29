'use strict';
// Writes dist/latest.yml, which tells installed copies what the newest version is and how to check the download.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { version } = require('../package.json');

const name = 'QSO-Relay-Setup.exe';
const dist = path.join(__dirname, '..', 'dist');
const data = fs.readFileSync(path.join(dist, name));
const sha512 = crypto.createHash('sha512').update(data).digest('base64');
fs.writeFileSync(path.join(dist, 'latest.yml'), `version: ${version}
files:
  - url: ${name}
    sha512: ${sha512}
    size: ${data.length}
path: ${name}
sha512: ${sha512}
releaseDate: '${new Date().toISOString()}'
`);
console.log(`latest.yml written for version ${version}`);
