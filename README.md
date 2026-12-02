# Audio generators

Portable Yamaha YM2612 and OPL3 rendering for audio applications. The TypeScript driver accepts WebAssembly bytes. The voice engine takes chip, channel state and gain evaluation from its caller. The caller owns storage, musical events, transport and output.

The portable NES music synth uses TypeScript. It has four pulse widths, a 32-step triangle, long and short noise, independent MIDI voices and a linear ADSR envelope. The pulse and triangle keep MIDI pitch. The noise clock follows the closest NTSC hardware rate to 32 times the note frequency. This mode needs no ROM, external samples, native code or WebAssembly. [Pulse](https://www.nesdev.org/wiki/APU_Pulse), [triangle](https://www.nesdev.org/wiki/APU_Triangle), [noise](https://www.nesdev.org/wiki/APU_Noise).

The custom wave repeats one 16-, 32- or 64-step table at the note frequency. The synth removes the table's mean and integrates the step areas in each audio frame. Optional note-local envelopes set volume, pitch and pulse duty for a fixed time per step. Volume multiplies ADSR. Pitch adds to the MIDI note and expression. Each lane holds its last value, and all lanes hold their current values during ADSR release.

The `vendor/ymfm` Git submodule pins `81aec25ccbb98f4873a255f7551ac4dadac59b4a`. The GPL-3.0 license covers this repository's own code. `THIRD_PARTY_NOTICES.txt` contains the ymfm and linked compiler runtime notices for distribution.

The shipped `assets/ymfm.wasm` was built with WASI SDK 20.0.m. The component build entry point is `scripts/build-ymfm-wasm.ts`. Pass the path of the unpacked WASI SDK. Use `native/audio/CMakeLists.txt` for the native component build. The WASM module has no imports. Its ABI exports memory, initialization, malloc/free and the four `rachana_ymfm_*` functions. It renders up to 4096 interleaved stereo float32 frames per call at 8000-192000 Hz. Each active note has its own chip.
