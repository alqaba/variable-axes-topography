# Variable-axes Topography — Demo

Interactive web demo for *Variable-axes Topographical Maps: A Compute-efficient
Alternative for Visualizing Large Photogrammetry Models* (ARCHIVING 2026).

Drop a `.glb` in the browser and the model is sliced into evenly spaced
topography lines along the X, Y, and Z axes. Everything runs client-side —
models are never uploaded.

## Features

- Per-axis toggle, line count (slider 1–512, custom input up to 2048), and color
- Lock button to drive all three axes from one slider
- Ghosted source-mesh overlay
- Live stats: segment counts, topography size vs. source size, slice time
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
