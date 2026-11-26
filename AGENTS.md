# Audio Generators

## Ownership

- `native/audio/` owns the portable chip ABI. `src/` owns the byte-based WASM driver and Yamaha voice engine.
- `assets/ymfm.wasm` is the shipped runtime. `scripts/build-ymfm-wasm.ts` builds that runtime with the explicit WASI SDK path.
- `vendor/ymfm` is the original pinned upstream submodule. Keep its files and license unchanged. `THIRD_PARTY_NOTICES.txt` carries the generator distribution notices from the named canonical sources.

## Local Contracts

- Develop on `dev`. Consumers pin a commit. Keep alphaTab, project formats, track assignment, transport and output devices in the consumer.
- Retain the ABI, chip timing, patches and one chip per attack. Keep temporary build output under `tmp/`.
- Run component builds or tests only with explicit authorization.
