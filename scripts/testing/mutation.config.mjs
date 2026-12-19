import config from '../framework.vitest.config.ts';
const { file, from, to } = JSON.parse(process.env.ANSERON_MUTATION);
export default {
  ...config,
  cacheDir: process.env.MUTATION_DIR,
  test: { ...config.test, experimental: { fsModuleCache: false } },
  plugins: [
    {
      name: 'isolated-mutant',
      enforce: 'pre',
      transform(code, id) {
        if (!file || !id.endsWith('/packages/' + file)) return;
        if (!code.includes(from)) throw Error('Mutation site changed ' + file);
        return { code: code.replaceAll(from, to), map: null };
      },
    },
  ],
};
