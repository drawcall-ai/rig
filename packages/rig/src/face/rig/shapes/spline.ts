/**
 * A thin-plate spline through points of any dimension, kernel r² log r plus an affine part: a smooth interpolant of
 * values given at scattered points, without a crease at the points themselves, which carries the motion table's sparse
 * motions across the face.
 */
export class Spline {
  private readonly dimension: number
  private readonly width: number
  /** Per kernel term, then the affine part's constant and per-coordinate factors: a weight per output value. */
  private readonly weights: Float64Array

  /** Interpolates `values[i]` at `points[i]`; every value has the same length. */
  constructor(private readonly points: number[][], values: number[][]) {
    const d = (this.dimension = points[0].length)
    this.width = values[0].length
    const affine = (p: number[]) => [1, ...p]
    const a = [
      ...points.map((p) => [...points.map((q) => kernel(distance(p, q))), ...affine(p)]),
      ...Array.from({ length: d + 1 }, (_, k) => [...points.map((p) => affine(p)[k]), ...new Array<number>(d + 1).fill(0)]),
    ]
    const b = [...values.map((v) => v.slice()), ...Array.from({ length: d + 1 }, () => new Array<number>(this.width).fill(0))]
    this.weights = Float64Array.from(solve(a, b).flat())
  }

  /** The interpolated values at `p`, into `out`. */
  at(p: ArrayLike<number>, out = new Float64Array(this.width)): Float64Array {
    const { points, dimension, width, weights } = this
    out.fill(0)
    const add = (row: number, factor: number) => {
      for (let j = 0; j < width; j++) out[j] += weights[row * width + j] * factor
    }
    points.forEach((q, i) => add(i, kernel(distance(p, q))))
    add(points.length, 1)
    for (let k = 0; k < dimension; k++) add(points.length + 1 + k, p[k])
    return out
  }
}

const kernel = (r: number) => (r ? r * r * Math.log(r) : 0)

function distance(p: ArrayLike<number>, q: ArrayLike<number>): number {
  let sum = 0
  for (let k = 0; k < q.length; k++) sum += (p[k] - q[k]) ** 2
  return Math.sqrt(sum)
}

/** Solves a x = b for every column of b, by Gaussian elimination with partial pivoting. */
function solve(a: number[][], b: number[][]): number[][] {
  const n = a.length
  for (let c = 0; c < n; c++) {
    let pivot = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r
    ;[a[c], a[pivot]] = [a[pivot], a[c]]
    ;[b[c], b[pivot]] = [b[pivot], b[c]]
    if (Math.abs(a[c][c]) < 1e-14) throw new Error('face: two landmarks or control points coincide; each must be its own point')
    for (let r = c + 1; r < n; r++) {
      const k = a[r][c] / a[c][c]
      if (!k) continue
      for (let j = c; j < n; j++) a[r][j] -= k * a[c][j]
      for (let j = 0; j < b[r].length; j++) b[r][j] -= k * b[c][j]
    }
  }
  const x = b.map((row) => row.map(() => 0))
  for (let r = n - 1; r >= 0; r--) {
    for (let j = 0; j < b[r].length; j++) {
      let s = b[r][j]
      for (let i = r + 1; i < n; i++) s -= a[r][i] * x[i][j]
      x[r][j] = s / a[r][r]
    }
  }
  return x
}
