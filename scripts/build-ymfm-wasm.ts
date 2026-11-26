import { mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";

const sdk = process.argv[2];
if (!sdk) throw new Error("Choose the unpacked WASI SDK folder, for example: bun scripts/build-ymfm-wasm.ts tmp/wasi-sdk-20.0+m");
const root = resolve(import.meta.dirname, "..");
const sdkRoot = resolve(sdk), sourceRoot = resolve(root, "vendor/ymfm/src"), output = resolve(root, "assets");
await mkdir(output, { recursive: true });
const sources = [resolve(root, "native/audio/ymfm-engine.cpp"), ...["ymfm_adpcm.cpp", "ymfm_pcm.cpp", "ymfm_ssg.cpp", "ymfm_opn.cpp", "ymfm_opl.cpp"].map(name => join(sourceRoot, name))];
const exports = ["malloc", "free", "rachana_ymfm_create", "rachana_ymfm_destroy", "rachana_ymfm_write", "rachana_ymfm_render"].map(name => `-Wl,--export=${name}`);
const child = Bun.spawn([join(sdkRoot, "bin", `clang++${process.platform === "win32" ? ".exe" : ""}`), `--sysroot=${join(sdkRoot, "share", "wasi-sysroot")}`, "-std=c++17", "-O3", "-DNDEBUG", "-fno-exceptions", "-fno-rtti", "-mexec-model=reactor", "-Wl,--initial-memory=16777216", "-Wl,--max-memory=134217728", "-Wl,-z,stack-size=1048576", ...exports, `-I${sourceRoot}`, ...sources, "-o", join(output, "ymfm.wasm")], { stdout: "inherit", stderr: "inherit" });
if (await child.exited !== 0) throw new Error("Cannot build the Yamaha WASM component. Use a complete WASI SDK and correct the compiler error, then run this command again.");
