import { createHash } from 'node:crypto'

/** A short SHA-256 of the arrays' bytes, in order, for pinning exact numeric output. */
export function hash(...arrays: ArrayBufferView[]): string {
  const digest = createHash('sha256')
  for (const array of arrays) digest.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
  return digest.digest('hex').slice(0, 16)
}
