// tsc copies contract.json into dist but not the emitted contract.d.ts the declarations import.
import { copyFileSync } from 'node:fs';

copyFileSync(
  new URL('../src/db/contract.d.ts', import.meta.url),
  new URL('../dist/db/contract.d.ts', import.meta.url),
);
