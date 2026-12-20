/**
 * Computes a lightweight 64-bit SimHash over normalized alphanumeric tokens
 * returned as a 16-character lowercase hex string.
 */
export function computeTextSimHash(text: string): string | null {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .trim();
  if (!normalized) return null;

  const tokens = normalized.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;

  // Count token frequencies (capped to avoid long document skew)
  const weights = new Map<string, number>();
  const maxTokens = Math.min(tokens.length, 4000);
  for (let i = 0; i < maxTokens; i++) {
    const tok = tokens[i];
    weights.set(tok, (weights.get(tok) || 0) + 1);
  }

  const bitWeights = new Int32Array(64);
  const FNV_OFFSET = 0xcbf29ce484222325n;
  const FNV_PRIME = 0x100000001b3n;
  const MASK_64 = 0xffffffffffffffffn;

  for (const [token, weight] of weights.entries()) {
    let hash = FNV_OFFSET;
    for (let i = 0; i < token.length; i++) {
      hash ^= BigInt(token.charCodeAt(i));
      hash = (hash * FNV_PRIME) & MASK_64;
    }

    for (let bit = 0; bit < 64; bit++) {
      if (((hash >> BigInt(bit)) & 1n) === 1n) {
        bitWeights[bit] += weight;
      } else {
        bitWeights[bit] -= weight;
      }
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (bitWeights[bit] > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }

  return fingerprint.toString(16).padStart(16, "0");
}

/**
 * Computes Hamming distance (0..64) between two 16-char hex SimHash values.
 */
export function simHashHammingDistance(hexA: string, hexB: string): number {
  try {
    let x = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
    let dist = 0;
    while (x > 0n) {
      x &= x - 1n;
      dist++;
    }
    return dist;
  } catch {
    return 64;
  }
}
