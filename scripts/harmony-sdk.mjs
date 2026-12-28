// Keep the commercial HarmonyOS compatibility floor separate from the Linux probe.
export function harmonySdkApi(metadata, env = process.env) {
  const api = Number(metadata.apiVersion);
  const expected = env.ANSERONUI_OPENHARMONY_CI === '1' ? 23 : 21;
  if (api !== expected) throw new Error(`Expected ${expected === 23 ? 'OpenHarmony 6.1' : 'HarmonyOS 6.0.1'} API ${expected} SDK, received API ${api}.`);
  return api;
}
