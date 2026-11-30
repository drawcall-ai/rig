/**
 * Whether `value`, data read back from a file, has the structure of `shape`: a number or string, a value of its type;
 * an array of one shape, an array of values of that shape; a longer array, a tuple of those shapes; an object, those
 * properties, or under `*` any properties, of those shapes.
 */
export function matches<T>(value: unknown, shape: unknown): value is T {
  if (typeof shape !== 'object' || shape === null) return typeof value === typeof shape
  if (Array.isArray(shape)) return Array.isArray(value) && (shape.length === 1 ? value.every((item) => matches(item, shape[0])) : value.length === shape.length && shape.every((s, i) => matches(value[i], s)))
  if (typeof value !== 'object' || value === null) return false
  const fields = new Map(Object.entries(value))
  return Object.entries(shape).every(([key, s]) => (key === '*' ? [...fields.values()].every((v) => matches(v, s)) : matches(fields.get(key), s)))
}
