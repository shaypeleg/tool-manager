import { cp } from 'node:fs/promises';

await cp(new URL('../catalog/', import.meta.url), new URL('../dist/catalog/', import.meta.url), { recursive: true });
