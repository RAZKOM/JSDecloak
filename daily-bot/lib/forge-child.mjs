/** Entry point of the jailed process: one JSON request on stdin, one JSON reply on stdout. */
import { readFileSync } from 'node:fs';
import { forge } from './forge.mjs';

const reply = await forge(JSON.parse(readFileSync(0, 'utf8')));
process.stdout.write(JSON.stringify(reply));
