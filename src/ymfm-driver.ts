export interface YmfmDriver {
  create(kind: 1 | 2, sampleRate: number): number;
  destroy(handle: number): void;
  write(handle: number, address: number, value: number): void;
  render(handle: number, output: Float32Array, frames: number): void;
}
interface YmfmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(bytes: number): number;
  rachana_ymfm_create(kind: number, sampleRate: number): number;
  rachana_ymfm_destroy(handle: number): void;
  rachana_ymfm_write(handle: number, address: number, value: number): void;
  rachana_ymfm_render(handle: number, output: number, frames: number): void;
}

export async function createYmfmDriver(bytes: ArrayBuffer): Promise<YmfmDriver> {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const runtime = instance.exports as YmfmExports;
  runtime._initialize();
  const outputPointer = runtime.malloc(4096 * 2 * 4);
  if (!outputPointer) throw new Error("Cannot prepare the Yamaha generator. Close unused instruments and select it again.");
  return {
    create: (kind, sampleRate) => { const handle = runtime.rachana_ymfm_create(kind, sampleRate); if (!handle) throw new Error("Cannot start the Yamaha generator. Use a sample rate from 8000 to 192000 Hz, for example 48000, and select the instrument again."); return handle; },
    destroy: handle => runtime.rachana_ymfm_destroy(handle),
    write: (handle, address, value) => runtime.rachana_ymfm_write(handle, address, value),
    render(handle, output, frames) {
      if (!Number.isInteger(frames) || frames < 1 || frames > 4096 || output.length < frames * 2) throw new Error("Cannot render the Yamaha generator. Request 1 to 4096 stereo frames, for example 64.");
      runtime.rachana_ymfm_render(handle, outputPointer, frames);
      output.set(new Float32Array(runtime.memory.buffer, outputPointer, frames * 2));
    },
  };
}
