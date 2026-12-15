# Third-Party Licenses and Provenance

This document describes the origin of code and data shapes used by GridStamp
and certifies the absence of non-commercially-licensed research code.

GridStamp is released under the **Apache License 2.0** (see `LICENSE`).

---

## Clean-room declaration: 3D Gaussian Splatting

GridStamp contains **no code derived from, copied from, or translated from**
the Inria / Max Planck Institute reference implementation of 3D Gaussian
Splatting at
[`graphdeco-inria/gaussian-splatting`](https://github.com/graphdeco-inria/gaussian-splatting),
which is licensed for non-commercial use only.

What GridStamp *does* contain:

- **A TypeScript interface `GaussianSplat`** describing the 59-parameter splat
  data shape (3 position + 3 scale + 4 rotation quaternion + 1 opacity +
  48 spherical-harmonics coefficients). This is used purely as a data
  interchange format — a contract between producers and consumers of spatial
  data. Data formats are not copyrightable, and the 59-parameter shape is
  public scientific knowledge described across multiple independent papers
  and implementations released after the original 2023 paper.

- **A generic `gaussian(x, center, sigma)` math function** implementing the
  classical Gaussian bell curve `f(x) = peak * exp(-((x - center)^2) /
  (2 * sigma^2))`. This function pre-dates computer graphics by roughly two
  centuries (Gauss, 1809) and is common mathematical knowledge.

- **A CPU forward-pass splat renderer** (`src/render/splat-renderer.ts`, added
  after 1.4.4) that renders the expected view used for proof-of-location. It was
  written from scratch in TypeScript from the published algorithm (Kerbl et al.
  2023; EWA splatting, Zwicker et al. 2001): project each Gaussian with the
  perspective Jacobian, sort by depth, alpha-composite front to back,
  degree-0 spherical-harmonics colour. No code was copied, translated or
  derived from `graphdeco-inria/gaussian-splatting`; numeric defaults (0.3 px²
  screen-space low-pass, 0.99 alpha cap, 1/255 skip threshold) are the
  conventional values used across the 3DGS literature and permissive
  implementations such as gsplat. It has no training or backward pass.
- **Placeholder integration points** in `src/memory/spatial-memory.ts` where
  live perception could feed splats into memory. These still store empty
  arrays (`splats: []`); reference maps are supplied by the caller.

GridStamp does **not** contain:

- Any CUDA kernels, PyTorch modules, or differentiable rasterizers from the
  Inria reference implementation.
- Any training or optimization code from `graphdeco-inria/gaussian-splatting`
  or its forks.
- Any model weights, scene files, or datasets derived from Inria publications.

If GridStamp adds a Gaussian splatting rasterizer in the future, it will be
sourced from one of the following permissively-licensed alternatives, or
developed clean-room from the public scientific literature:

- [`gsplat` by Nerfstudio](https://github.com/nerfstudio-project/gsplat) — Apache 2.0
- Other Apache / MIT / BSD-licensed implementations available at the time.

Any commercial use of the Inria reference implementation would require an
explicit commercial license from Inria (contact: `stip-sophia.transfert@inria.fr`).
GridStamp does not rely on such a license and does not require its users to
obtain one.

---

## SPZ decoder (Niantic Labs / Adobe, MIT)

`src/render/splat-loader.ts` decodes SPZ files. The stream layout and the
dequantisation constants (24-bit fixed-point positions, `byte/16 - 10` log
scales, colour scale 0.15, smallest-three quaternions, `(b-128)/128` SH) follow
the MIT-licensed reference implementation at
[`nianticlabs/spz`](https://github.com/nianticlabs/spz)
(`src/cc/load-spz.cc`, `src/cc/splat-utils.h`), ported to TypeScript:

> MIT License
>
> Copyright (c) 2025 Niantic Labs
> Copyright (c) 2025 Adobe Inc.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

---

## LPIPS (optional, NOT bundled)

Real LPIPS is optional. GridStamp ships **no model weights** and downloads
none. `scripts/export-lpips-onnx.py` exports a model on the user's machine
from the `lpips` Python package; the user points GridStamp at the file
(`GRIDSTAMP_LPIPS_ONNX` or `{ modelPath }`). Licences of what that file contains:

- LPIPS code and linear-layer weights (`lpips/weights/v0.1/*.pth`) —
  **BSD-2-Clause**, Copyright (c) 2018 Richard Zhang, Phillip Isola, Alexei A.
  Efros, Eli Shechtman, Oliver Wang
  ([`richzhang/PerceptualSimilarity`](https://github.com/richzhang/PerceptualSimilarity)).
- Backbone (AlexNet / SqueezeNet / VGG ImageNet weights) — downloaded by
  `torchvision` (code BSD-3-Clause). torchvision's documentation says its
  pre-trained weights may carry their own terms derived from the training
  dataset (ImageNet). Because that is not an unambiguous permissive licence,
  GridStamp does not redistribute an exported model. Check these terms before
  you redistribute one.

The ONNX runtime, `onnxruntime-node` (MIT, Microsoft), is an optional peer
dependency loaded only when a model is configured. When it or the model is
missing, GridStamp uses its built-in approximation and records
`lpipsMethod: "approx"` in the proof.

---

## Runtime dependencies

GridStamp has three runtime dependencies, all under permissive licenses:

- `merkletreejs` — MIT (for Merkle tree integrity verification)
- `sharp` — Apache 2.0 (for image processing in frame capture)
- `ssim.js` — MIT (for structural similarity comparison in spatial verification)

Development-only dependencies (used during build and test, not shipped to
users) are listed in `package.json` under `devDependencies`. Each is under a
permissive license (Apache 2.0, MIT, BSD, or ISC):

- `typescript` — Apache 2.0 (Microsoft)
- `vitest` — MIT
- `@vitest/coverage-v8` — MIT
- `eslint` — MIT
- `@types/node` — MIT

---

## Contact

If you believe GridStamp contains code in violation of a third-party license,
please contact: **omiagbogold@icloud.com**. We will investigate and remediate
any substantiated claim promptly.

---

_Last reviewed: 2026-12-14._
