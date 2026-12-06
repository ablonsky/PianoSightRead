import initWasm, {
  engine_info,
  initSync,
  rating_to_grade_band,
  type EngineInfo,
  type GradeDisplay,
} from '../wasm-pkg/sightread_engine.js';

export type { EngineInfo, GradeDisplay };

let initialized = false;
let initPromise: Promise<void> | null = null;

/**
 * Initialize the Rust WASM Core Engine once in the browser.
 */
export async function initEngine(): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = initWasm().then(() => {
      initialized = true;
    });
  }
  await initPromise;
}

/**
 * Synchronous initializer for Node/Vitest tests where WASM bytes are loaded from disk.
 */
export function initEngineFromBytes(bytes: BufferSource): void {
  if (initialized) return;
  initSync({ module: bytes });
  initialized = true;
}

function assertInitialized(): void {
  if (!initialized) {
    throw new Error('Rust WASM engine not initialized. Call initEngine() first.');
  }
}

export function getEngineInfo(): EngineInfo {
  assertInitialized();
  return engine_info();
}

export function getGradeBand(rating: number): GradeDisplay {
  assertInitialized();
  return rating_to_grade_band(rating);
}
