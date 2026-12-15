"""
Export LPIPS (Zhang et al., CVPR 2018) to ONNX for GridStamp's optional real-LPIPS path.

GridStamp never ships or auto-downloads these weights. Run this once on a machine
with PyTorch, then point GridStamp at the file:

    pip install torch torchvision lpips onnx
    python scripts/export-lpips-onnx.py --net alex --out lpips-alex.onnx
    export GRIDSTAMP_LPIPS_ONNX=$PWD/lpips-alex.onnx     # or pass { modelPath } in code

If `lpips` is not pip-installed you can point at an unpacked copy:
    python scripts/export-lpips-onnx.py --lpips-src /path/to/unpacked/wheel

Model contract (what src/verification/lpips.ts expects):
    inputs : "in0", "in1"  float32 [1, 3, H, W], RGB scaled to [-1, 1]
    output : "distance"    float32 [1, 1, 1, 1], LPIPS distance (lower = more similar)
    H and W are dynamic axes.

Licences (check before redistributing the exported file):
  * LPIPS code + linear-layer weights (lpips/weights/v0.1/*.pth): BSD-2-Clause,
    Copyright (c) 2018 Richard Zhang et al. (github.com/richzhang/PerceptualSimilarity).
  * Backbone (AlexNet / SqueezeNet / VGG ImageNet weights) is downloaded by torchvision.
    torchvision's code is BSD-3-Clause, but its docs state pre-trained weights "may have
    their own licenses or terms and conditions derived from the dataset used for
    training" (ImageNet). That is why GridStamp does not bundle the exported model.
"""
import argparse
import sys


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--net", choices=["alex", "squeeze", "vgg"], default="alex")
    ap.add_argument("--out", default=None)
    ap.add_argument("--lpips-src", default=None, help="directory containing the lpips package")
    ap.add_argument("--opset", type=int, default=17)
    args = ap.parse_args()
    if args.lpips_src:
        sys.path.insert(0, args.lpips_src)

    import torch
    import lpips  # noqa: E402

    out = args.out or f"lpips-{args.net}.onnx"
    model = lpips.LPIPS(net=args.net, version="0.1", verbose=False).eval()

    class Wrapper(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, in0, in1):
            return self.m(in0, in1, normalize=False)

    w = Wrapper(model).eval()
    dummy0 = torch.rand(1, 3, 120, 160) * 2 - 1
    dummy1 = torch.rand(1, 3, 120, 160) * 2 - 1
    with torch.no_grad():
        ref = w(dummy0, dummy1).item()
    torch.onnx.export(
        w,
        (dummy0, dummy1),
        out,
        input_names=["in0", "in1"],
        output_names=["distance"],
        dynamic_axes={"in0": {2: "h", 3: "w"}, "in1": {2: "h", 3: "w"}},
        opset_version=args.opset,
        dynamo=False,
    )
    try:
        import onnx

        m = onnx.load(out)
        meta = m.metadata_props.add()
        meta.key = "lpips_net"
        meta.value = args.net
        onnx.save(m, out)
    except ImportError:
        pass
    print(f"wrote {out}  net={args.net}  torch reference distance on random input={ref:.6f}")


if __name__ == "__main__":
    main()
