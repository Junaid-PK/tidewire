import { readdir } from 'node:fs/promises';
const dir = new URL('../../public/js/panels/', import.meta.url);
export default [
  {
    path: '/api/panels',
    handler: async () => ({
      panels: (await readdir(dir))
        .filter((f) => /^[a-z]+\.js$/.test(f))
        .map((f) => f.slice(0, -3))
        .sort(),
    }),
  },
];
