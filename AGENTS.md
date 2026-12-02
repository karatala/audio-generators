# Audio Generators

## Ownership

- `native/audio/` owns the portable chip ABI. `src/` owns the byte-based WASM driver, Yamaha voice engine and NES music synth.
- `assets/ymfm.wasm` is the shipped runtime. `scripts/build-ymfm-wasm.ts` builds that runtime with the explicit WASI SDK path.
- `vendor/ymfm` is the original pinned upstream submodule. Keep its files and license unchanged. `THIRD_PARTY_NOTICES.txt` carries the generator distribution notices from the named canonical sources.

## Local Contracts

- Develop on `dev`. Consumers pin a commit. Keep alphaTab, project formats, track assignment, transport and output devices in the consumer.
- Retain the Yamaha ABI, chip timing, patches and one chip per attack. Keep temporary build output under `tmp/`.
- NES uses the portable TypeScript voice engine. Keep the 2A03 NTSC step shapes, noise clocks and feedback taps, with independent musical voices and ADSR. Use the caller's channel state and note gain. Graceful end releases NES voices with their ADSR tails, even if the pedal is down.
- A custom NES wave is one DC-centered period of 16, 32 or 64 quantized cells. Compile its frame integration and note-local envelope steps before rendering. Keep independent volume, pitch and pulse duty lanes, hold each last value, and freeze the lane position at logical release. Keep MIDI pitch controls live during release.
- Run component builds or tests only with explicit authorization.
