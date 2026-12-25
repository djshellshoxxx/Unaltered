import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// FR-8: the commands shown on screen and printed on paper must run as they are. The reference client (0.7.2 and 0.8.0,
// otsclient/args.py) knows only -f and -d for `verify`, and refuses a long form such as --file.
it('shows only options that the reference client accepts', () => {
  const src = new URL('../../src/', import.meta.url);
  const commands = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    .flatMap((f) => readFileSync(new URL(f.replaceAll('\\', '/'), src), 'utf8').replaceAll('\\n', '\n').match(/\bots (?:verify|upgrade|info|stamp) [\w.-]+(?: [\w.-]+)*/g) ?? []);
  expect(commands).toContain('ots verify -f YOUR_FILE YOUR_FILE.ots');
  expect(commands).toContain('ots verify -f ORIGINAL_FILE receipt.ots');
  expect(commands.filter((c) => / --/.test(c) || (c.startsWith('ots verify') && !c.startsWith('ots verify -f ')))).toEqual([]);
});
