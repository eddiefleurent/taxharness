# Third-Party Notices

TaxHarness is licensed under `AGPL-3.0-only` (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).

This file documents the runtime third-party software dependencies, direct and transitive, declared in [package.json](package.json) and pinned in [bun.lock](bun.lock).

| Package | Version | License | Upstream |
| :--- | :--- | :--- | :--- |
| `@jitl/quickjs-ng-wasmfile-release-sync` | `0.32.0` | MIT | https://github.com/justjake/quickjs-emscripten |
| `@libpdf/core` | `0.5.4` | MIT | https://libpdf.dev |
| `hono` | `5.0.3` | MIT | https://hono.dev |
| `pdf-lib` | `1.17.1` | MIT | https://pdf-lib.js.org |
| `pdfjs-dist` | `6.5.438` | Apache-2.0 | https://mozilla.github.io/pdf.js/ |
| `quickjs-emscripten-core` | `0.32.0` | MIT | https://github.com/justjake/quickjs-emscripten |
| `react` | `19.3.1` | MIT | https://react.dev/ |
| `react-dom` | `19.3.1` | MIT | https://react.dev/ |
| `zod` | `4.6.7` | MIT | https://zod.dev |

## Optional Runtime Dependencies

| Package | Version | License | Upstream |
| :--- | :--- | :--- | :--- |
| `@napi-rs/canvas` | `1.2.1` | MIT | https://github.com/Brooooooklyn/canvas |

## Transitive Runtime Dependencies

| Package | Version | License | Required by |
| :--- | :--- | :--- | :--- |
| `@jitl/quickjs-ffi-types` | `0.32.0` | MIT | `@jitl/quickjs-ng-wasmfile-release-sync`, `quickjs-emscripten-core` |
| `@noble/ciphers` | `2.5.0` | MIT | `@libpdf/core` |
| `@noble/hashes` | `2.5.0`, `1.8.0` | MIT | `@libpdf/core`, `pkijs` |
| `@pdf-lib/standard-fonts` | `1.0.0` | MIT | `pdf-lib` |
| `@pdf-lib/upng` | `1.0.1` | MIT | `pdf-lib` |
| `@scure/base` | `2.5.1` | MIT | `@libpdf/core` |
| `asn1js` | `3.1.0` | BSD-3-Clause | `@libpdf/core`, `pkijs` |
| `bytestreamjs` | `2.0.1` | BSD-3-Clause | `pkijs` |
| `lru-cache` | `11.6.0` | BlueOak-1.0.0 | `@libpdf/core` |
| `pako` | `2.2.0`, `1.0.11` | MIT AND Zlib | `@libpdf/core`, `pdf-lib`, `@pdf-lib/standard-fonts`, `@pdf-lib/upng` |
| `pkijs` | `3.4.3` | BSD-3-Clause | `@libpdf/core` |
| `pvtsutils` | `1.3.6` | MIT | `asn1js`, `pkijs` |
| `pvutils` | `1.2.0` | MIT | `asn1js`, `pkijs` |
| `scheduler` | `0.28.0` | MIT | `react-dom` |
| `tslib` | `2.9.1`, `1.14.1` | 0BSD | `asn1js`, `pkijs`, `pvtsutils`, `pdf-lib` |

## License Notes

- **Apache-2.0 (`pdfjs-dist`)**: Licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Copyright Mozilla Foundation and contributors.
- **MIT (`@jitl/quickjs-ng-wasmfile-release-sync`, `@libpdf/core`, `hono`, `pdf-lib`, `quickjs-emscripten-core`, `react`, `react-dom`, `zod`)**: Licensed under the MIT License (https://opensource.org/licenses/MIT). Copyright belongs to each package's respective authors and contributors.
- **Optional dependency (`@napi-rs/canvas`)**: MIT licensed, used optionally for local PDF rasterization when installed.
