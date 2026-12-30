/**
 * Loaded with --import into a worker that has to die: kills the process right before or after its Nth write to disk.
 * Every write counts twice, so counting up from 1 visits each moment at which a crash can leave something half done.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, StatementSync } from 'node:sqlite';

const { DIE_AT, DIE_IN } = process.env;
let moment = 0;
const step = () => { if (++moment === Number(DIE_AT)) process.kill(process.pid, 'SIGKILL'); };

type Fn = (...args: unknown[]) => unknown;
function around(on: object, name: string, counts: (args: unknown[]) => boolean) {
  const target = on as Record<string, Fn>;
  const real = target[name]!;
  target[name] = function (this: unknown, ...args) {
    if (!counts(args)) return real.apply(this, args);
    step();
    const result = real.apply(this, args);
    step();
    return result;
  };
}
const ours = ([path]: unknown[]) => typeof path === 'string' && path.startsWith(DIE_IN!);
for (const name of ['appendFileSync', 'writeFileSync', 'renameSync', 'linkSync', 'unlinkSync']) around(fs, name, ours);
around(fs, 'openSync', (args) => ours(args) && args[1] === 'wx');
around(DatabaseSync.prototype, 'exec', () => true);
around(StatementSync.prototype, 'run', () => true);
syncBuiltinESMExports();
