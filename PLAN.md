# Topography Demo — Implementation Plan

Website demo for *Variable-axes Topographical Maps: A Compute-efficient Alternative
for Visualizing Large Photogrammetry Models* (ARCHIVING 2026).

The site lets a user drop in a GLB, slice it along X/Y/Z into evenly spaced
topography lines, tune density per axis, color each axis, and export a GLB with
the topography embedded as a toggleable layer — directly demonstrating the
paper's method and answering the "can we fit this into GLB?" question from the
notes.

---

## 1. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Build | Vite + TypeScript, no UI framework | gltf.report is similarly lean; the whole UI is one panel + canvas. Fast to ship, trivial to host as static files |
| 3D | Three.js (`GLTFLoader`, `GLTFExporter`, `OrbitControls`) | De-facto standard, exporter gives us GLB embedding for free |
| Slicing acceleration | `three-mesh-bvh` | BVH `shapecast` against a plane finds intersected triangles in O(log n) instead of brute-forcing all 5M triangles per slice — this is the difference between interactive sliders and seconds-long stalls |
| Heavy work | Web Worker | Slicing runs off the main thread; sliders stay responsive, results stream back per-axis |
| Compression support | `DRACOLoader` + optional `KHR_meshopt` decode | Real photogrammetry GLBs are usually Draco/meshopt compressed; without this the demo dies on the first real-world file |
| Hosting | Static (GitHub Pages / Netlify / university server) | No backend; everything is client-side, which is itself a selling point for the paper (low-bandwidth regions, accessibility argument) |

No server, no upload to a server — "upload" means drag-and-drop into the browser.
The model never leaves the user's machine (worth a line in the UI; heritage
institutions care).

## 2. Core algorithm — slicing

For each enabled axis:

1. Compute the model's world-space bounding box (all meshes merged into one
   indexed `BufferGeometry`, world transforms baked in).
2. Given line count **N** for that axis, place N planes evenly across the
   box extent: `t_i = min + extent * (i + 0.5) / N` (half-step inset so lines
   never sit exactly on the bbox faces — degenerate intersections).
   *Even spacing is guaranteed by construction.*
3. For each plane, intersect with the mesh:
   - BVH `shapecast` collects only triangles whose bounds straddle the plane.
   - Each straddling triangle contributes one segment (standard
     triangle–plane intersection: 2 edges cross → 2 points → 1 segment).
   - Output is a flat `Float32Array` of segment endpoints.
4. Result per axis: one `LineSegments` object (single draw call per axis,
   regardless of N — important for the paper's render-performance claims).

Notes:

- **Segments, not joined polylines, for display.** Rendering doesn't need
  connectivity. For *export* we optionally chain segments into polylines
  (mode `LINE_STRIP`) to shrink the GLB — see §5. v1 exports raw segments
  (mode `LINES`), polyline chaining is a fast-follow.
- **Recompute granularity:** slicing one axis at one density on a 5M-tri model
  with a BVH is tens of ms per plane batch; we recompute only the axis whose
  slider moved (or all three when locked). Debounced ~100 ms, with a busy
  indicator. BVH is built once per uploaded model (in the worker, a few
  seconds for 5M tris — show progress).
- Non-manifold/soup geometry (typical photogrammetry) is fine: per-triangle
  intersection makes no manifoldness assumptions. This also gives us honest
  material for the paper's "where does it break" section (open boundaries
  produce open contours).

## 3. UI / UX (gltf.report-inspired)

Monochrome, near-black background, single sans-serif, thin 1px borders.
Layout:

```
┌──────────────────────────────────────────────┬───────────────┐
│                                              │  TOPOGRAPHY   │
│                                              │  ───────────  │
│                                              │  ☑ X axis     │
│              3D viewport                     │    lines  ◯───────  64  [ 64 ] ▢color
│         (drag & drop GLB here)               │  ☑ Y axis     │
│                                              │    lines  ◯───────  64  [ 64 ] ▢color
│   "Drag a .glb here or click to browse"      │  ☐ Z axis     │
│                                              │    lines  ◯───────  64  [ 64 ] ▢color
│                                              │  ───────────  │
│                                              │  🔒 Lock axes │
│                                              │  ☐ Show mesh  │
│                                              │  ───────────  │
│                                              │  stats block  │
│                                              │  [Export GLB] │
└──────────────────────────────────────────────┴───────────────┘
```

Controls, per your spec:

- **Per-axis toggle** (X / Y / Z) — any combination on/off.
- **Per-axis line-count slider** — range 2–512 (log-scaled feel via stepped
  detents), plus a **number input** beside it accepting any custom value
  (clamped to 1–2048; >512 allowed via input only, with a "this may be slow"
  hint).
- **Lock button** — links all three sliders; moving any one sets all three.
  When engaged with unequal values, all axes snap to the moved slider's
  value. *(Decided.)*
- **Per-axis color** — native `<input type="color">` restyled to a small
  swatch. Defaults: RGB axis convention — X red (`#ff4444`), Y green
  (`#44cc66`), Z blue (`#4488ff`). *(Decided.)*
- **Show original mesh** toggle (ghosted, low opacity) — lets viewers see the
  contour lines against the source, mirrors Figure 1 of the paper.
- **Stats block** (gltf.report's signature): source triangle count, per-axis
  segment count, topography vertex bytes vs source mesh bytes, slice compute
  time. This quietly demonstrates the paper's Table 1 story (memory / size
  savings) live on the user's own model.

Empty state = full-viewport drop target. After load: model framed,
sensible default (X+Y+Z on at 64 lines, mirroring Figure 1c).
Also load a small bundled sample model so visitors without a GLB on hand see
the effect in one click ("try sample").

## 4. State model

```ts
interface AxisConfig { enabled: boolean; count: number; color: string }
interface AppState {
  axes: { x: AxisConfig; y: AxisConfig; z: AxisConfig }
  locked: boolean
  showSourceMesh: boolean
}
```

Single store, plain TS pub/sub (no framework needed). Every change →
debounced partial recompute → scene update.

## 5. GLB embedding (the export story)

Goal: one GLB containing both the original model and the topography as a
**separate, toggleable layer**.

Structure:

```
Scene
├─ (original model nodes, untouched)
└─ "Topography"                ← single parent node
   ├─ "Topography_X"           ← LineSegments, glTF primitive mode 1 (LINES)
   ├─ "Topography_Y"
   └─ "Topography_Z"
```

- Lines export as glTF `LINES` primitives with an unlit material
  (`KHR_materials_unlit`) carrying each axis's chosen color — unlit is the
  correct choice because lines have no meaningful normals, and it renders
  identically everywhere.
- **Toggleability** — two complementary mechanisms, both included:
  1. **`KHR_node_visibility`** on the `Topography` node — the ratified glTF
     extension for visibility; supported in three.js and landing in other
     viewers. Marked as `extensionsUsed` (not required), so viewers that
     don't know it simply show the layer.
  2. **Named node convention** — every DCC tool and viewer with a scene tree
     (Blender, three.js editor, Babylon sandbox, model-viewer via API) can
     hide a node by name. The single `Topography` parent makes this one click.
  This dual approach is honest material for the paper's "viewer
  compatibility" question: core glTF has no visibility flag, so we state the
  extension + convention pattern as the proposed practice.
- Implementation: `GLTFExporter` with a plugin hook for the visibility
  extension (small — ~30 lines). Original model re-exports from the loaded
  scene. Caveat to verify early: GLTFExporter re-encodes (drops Draco
  compression), so output can be larger than input. **Decided: acceptable
  for now** — ship the simple exporter; revisit binary GLB chunk surgery
  (appending to the original JSON + BIN chunks, perfect fidelity) during M3
  if size becomes a problem.
- Export button offers **two modes** (dropdown or two buttons):
  - *Model + topography* (the embed deliverable)
  - *Topography only* (tiny file — this is the paper's compact-representation
    artifact, likely the more interesting demo number: "23.5 MB vs 221 MB")

## 6. File/module layout

```
src/
  main.ts              // bootstrapping, drag-drop, file input
  state.ts             // AppState store + pub/sub
  viewer.ts            // scene, camera, controls, lights, framing
  ui/
    panel.ts           // right panel: axis rows, lock, export, stats
    axisRow.ts         // toggle + slider + number input + color swatch
  slicing/
    worker.ts          // Web Worker entry: build BVH, slice requests
    slicer.ts          // plane placement + triangle-plane intersection
    merge.ts           // bake world transforms, merge to one geometry
  export/
    exporter.ts        // GLTFExporter setup, topography node assembly
    visibility.ts      // KHR_node_visibility exporter plugin
  sample/              // small bundled demo .glb
index.html
styles.css             // monochrome theme
```

## 7. Milestones

1. **M1 — Viewer shell** (load GLB via drag-drop/browse, Draco/meshopt
   support, orbit, monochrome UI shell with dead controls, sample model).
2. **M2 — Slicing** (worker + BVH, X/Y/Z generation, wired sliders/toggles/
   lock/colors, debounced recompute, stats block). *Demo-able milestone.*
3. **M3 — Export** (GLB embed with Topography layer + visibility extension,
   topography-only export, round-trip test: re-import our own export).
4. **M4 — Polish** (slider feel, large-model stress test on a real
   photogrammetry scan, error states — non-GLB file, GLB with no mesh,
   empty axis result; mobile-passable layout; "model stays local" note).

Each milestone is independently reviewable; M2 is already enough to show
alongside the paper draft.

## 8. Risks & open questions

| Item | Risk / question | Mitigation / proposal |
|---|---|---|
| 5M-tri models in browser | Load + BVH build time, memory | BVH build in worker w/ progress bar; tested early in M2 with a real scan |
| GLTFExporter fidelity | Re-encode may drop Draco → bigger files | **Decided:** larger output acceptable for v1; revisit chunk surgery in M3 if needed |
| `KHR_node_visibility` viewer support | Still rolling out across viewers | Dual mechanism (extension + named-node convention); document in paper |
| Lock semantics | Snap-to-one-value vs preserve-ratio | **Decided:** snap all axes to the moved slider's value |
| Default colors | Which defaults | **Decided:** RGB axis convention (X red, Y green, Z blue) |
| Slider max | Where does "evenly spaced" stop being useful? | **Decided:** 512 on slider, 2048 via input with perf warning |
| Skinned/animated GLBs | Slicing animated meshes is ill-defined | v1: slice bind pose, note limitation |
| Point-cloud GLBs | Paper mentions point clouds, but plane-slicing needs surfaces | v1: meshes only; reject points primitives with a clear message (paper notes ask to "clarify input data format" — this is consistent: input is mesh) |

## 9. Explicitly out of scope (v1)

- Progressive LOD streaming (the paper's Figure 2 story) — natural v2: emit
  multiple density tiers into one GLB and switch by distance/bandwidth.
- Sub-axes / arbitrary-angle slicing planes (paper mentions as extension).
- USDZ export.
- Component-ranking compression pipeline (paper Figure 3).
- Server-side anything.
