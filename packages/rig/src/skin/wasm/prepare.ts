import type { PreparedSolve, WeightBuffers } from '../solve.js'
import { shared, single } from './bytes.js'
import type { Task } from './run.js'

const PAGE = 65536
const modules = new Map<string, Promise<WebAssembly.Module>>()

function compile(base64: string): Promise<WebAssembly.Module> {
  const module = modules.get(base64) ?? WebAssembly.compile(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)))
  modules.set(base64, module)
  return module
}

/** Lays out the grid and two weight buffers in one WASM memory, shared between `workers` tasks when there are several. */
export async function prepare({ grid, initial, free }: PreparedSolve, workers: number, cap: number) {
  const arrays = [grid.isInsideFlat, grid.insideIndices, grid.flatToLocal, initial.bones, initial.weights, initial.count]
  // The linker reserves two pages for the kernel's static data and initial stack.
  let size = 2 * PAGE
  const reserve = (bytes: number): number => {
    const offset = Math.ceil(size / 8) * 8
    size = offset + bytes
    return offset
  }
  // Both weight buffers start with the initial weights, since the blur writes only free cells.
  arrays.push(...arrays.slice(3))
  const offsets = arrays.map((array) => reserve(array.byteLength))
  const [inside, indices, map] = offsets
  const a = { bones: offsets[3], weights: offsets[4], count: offsets[5] }
  const b = { bones: offsets[6], weights: offsets[7], count: offsets[8] }
  const control = reserve(0)
  const stacks = Math.ceil((control + 16 + workers * 8) / 16) * 16
  const pages = Math.ceil((stacks + workers * PAGE) / PAGE)
  const module = await compile(workers > 1 ? shared : single)
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: workers > 1 })
  const heap = new Uint8Array(memory.buffer)
  arrays.forEach((array, index) => heap.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offsets[index]))
  const insideCount = grid.insideIndices.length
  const tasks: Task[] = Array.from({ length: workers }, (_, index) => ({
    module, memory, dimensions: grid.dimensions, free, inside, indices, map,
    a, b, stack: stacks + (index + 1) * PAGE, control, index, workers, cap,
  }))
  return {
    tasks,
    result(iterations: number): WeightBuffers {
      const final = iterations % 2 === 0 ? a : b
      return {
        bones: new Uint8Array(memory.buffer, final.bones, insideCount * 4),
        weights: new Float32Array(memory.buffer, final.weights, insideCount * 4),
        count: new Uint8Array(memory.buffer, final.count, insideCount),
      }
    },
  }
}
