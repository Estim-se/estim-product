/** Dedicated scheduler credential; never reuse inbound-channel, AI-job or provider secrets. */
export function channelAutoReplyWorkerAuthorized(expected: string | undefined, supplied: string | null): boolean {
  if (!expected || expected.length < 32 || expected.length > 512 || !supplied || supplied.length > 512) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(expected), b = encoder.encode(supplied);
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) mismatch |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return mismatch === 0;
}