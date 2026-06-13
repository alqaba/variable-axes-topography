# Variable-axes Topography — Demo

Interactive web demo for *Variable-axes Topographical Maps: A Compute-efficient
Alternative for Visualizing Large Photogrammetry Models* (ARCHIVING 2026).

Drop a `.glb` in the browser and the model is sliced into evenly spaced
topography lines along the X, Y, and Z axes. Everything runs client-side —
models are never uploaded.

## Features

- Per-axis toggle, line count (slider 1–512, custom input up to 2048), and color
- Lock button to drive all three axes from one slider
- Saliency-ranked compression: a single slider drops the lowest-saliency lines
  first (flat-region redundancy), shrinking the representation while preserving
  perceptually important detail
- Ghosted source-mesh overlay
- Live stats: segment counts, lines kept/dropped, topography size vs. source
  size, slice time
- GLB export with the topography embedded as a separate `Topography` node
  layer, marked with `KHR_node_visibility` (toggleable in supporting viewers,
  hideable by node name everywhere else), lines as `LINES` primitives with
  `KHR_materials_unlit` materials
- Topography-only GLB export (the compact representation from the paper)
- Draco-, meshopt-, and KTX2-compressed GLBs supported

## How slicing works

Slice planes are evenly spaced by construction: `t_i = min + extent · (i + 0.5) / N`
along each axis of the model's bounding box. Because spacing is uniform, the
planes a triangle straddles form a contiguous index range computed in O(1)
from its extent along the axis — so one linear pass over the triangles
resolves *all* planes on an axis (no BVH or spatial index needed). Each
straddling triangle contributes one line segment per plane via
triangle–plane intersection. A 5M-triangle scan slices at 512 planes in
~270 ms inside a Web Worker.

## Saliency & compression

Each contour line is ranked by **mesh saliency** — how much its part of the
surface matters perceptually — so low-saliency lines (redundant detail in flat
regions) can be dropped first. The compression slider is a percentile threshold
on this score.

The live website uses a cheap **curvature-proxy** saliency (Tier 0): per vertex,
the deviation of its normal from the 1-ring average, computed once per model in
the slicing worker. Each segment inherits the mean saliency of its source
triangle. See [src/slicing/saliency.ts](src/slicing/saliency.ts).

A heavier **multi-scale center-surround** saliency (Tier 1, in the spirit of Lee,
Varshney & Jacobs 2005) is also implemented for offline use.

## Evaluation harness

`tools/evaluate.ts` produces the paper's §6.3 saliency-weighted fidelity number
offline. It slices a model, applies saliency-ranked compression, samples points
on the original surface, measures each point's deviation from the nearest
remaining line, and reports the saliency-weighted error against the unweighted
mean. A weighted error far below the unweighted one means deviation concentrates
in low-saliency regions — i.e. the method preserves what matters.

```sh
npm run evaluate -- path/to/model.glb            # uncompressed GLB
npm run evaluate                                 # built-in sample mesh
npm run evaluate -- --lines 64 --compression 60 --tier0 --samples 50000 --out heatmap.csv
```

It also writes a per-sample CSV heatmap (position, deviation, saliency) for the
§6.3 figure. Runs on Node ≥ 22.6 (uses native TypeScript type-stripping); only
uncompressed GLBs are supported as input.

## Develop

```sh
npm install
npm run dev      # local dev server
npm run build    # type-check + production build to dist/
```

The build output in `dist/` is fully static and can be hosted anywhere.

## Paper

**Variable-axes Topographical Maps: A Compute-efficient Alternative for
Visualizing Large Photogrammetry Models**

Proposal for the IS&T Archiving Conference (ARCHIVING 2026).

### Authors

- Hussein Yaseen — University of Mosul, Iraq
- Adil Al Qaba — University of Mosul, Iraq
- Basim Mahmood — University of Mosul, Iraq
- Zohair Al-Ameen — University of Mosul, Iraq
- Julia Schnitzer — University of Brandenburg for Applied Sciences, Germany
