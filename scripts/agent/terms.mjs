export const max = Number.MAX_SAFE_INTEGER;
export function requireProof(ok, reason) {
  if (!ok) throw Error('Unsupported proof: ' + reason);
}
