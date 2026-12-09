import { cp, mkdir, rm } from 'node:fs/promises';

const web = new URL('../../web/dist/', import.meta.url);
const destination = new URL('../dist/web/', import.meta.url);
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await rm(destination, { recursive: true, force: true });
await cp(web, destination, { recursive: true });
