# Canvas benchmark (Milestone 995)

Run 2026-12-13T01:19:07.972Z. 153.0.8010.12 (Playwright 1.63.0), headed, ANGLE d3d11, uncapped (vsync and frame-rate limit off). Host: AMD Ryzen 9 5900X 12-Core Processor, 24 logical cores, win32 10.0.26300. GPU: ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Ti (0x00002482) Direct3D11 vs_5_0 ps_5_0, D3D11). An empty page gets requestAnimationFrame every 17.2 ms (median) on this host.

The page is the REAL `CanvasView`, `CanvasStore` and `bench-scenarios.ts` of `packages/savesphere-canvas` (not the spike engine); the scene is the spike's mix (the fixture `mixedScene`: 60 % ink, 13 % shapes, 1.6 % connectors, 0.4 % frames, 10 % text, 10 % cards, 5 % images; 30-point synthetic strokes) in a 7,700 x 4,700 unit area, so the 10,000-element scene is twice as dense. Viewport 1600 x 900 CSS px, dpr 1. **Work** is the main-thread time of the scenario step plus `view.step` per frame (median of the runs for p95; the worst run for the tail). Gate: work p95 <= 16.7 ms, and while `drag-50-selected` drags, at most 10 tiles rastered.

## 5,000 elements

Load 162.1 ms (add 101.4 ms, view 60.7 ms); encoded state 0.785 MiB; hit test 0.0382 ms; rbush query 0.9328 ms; first paint of the fitted view 95 ms in 2 frames.

| Scenario | fps (uncapped) | work p50 ms | work p95 ms (median, worst) | work max ms | tiles rastered | tiles cached | DOM nodes | Gate |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pan-100 | 415.35 | 0.2 | 0.4 (0.4) | 3.4 | 34 (worst 34) | 46 | 71 | PASS |
| pan-25 | 1559.69 | 0.1 | 0.2 (0.2) | 9.1 | 34 (worst 34) | 49 | 260 | PASS |
| pan-10-all-visible | 2597.12 | 0.1 | 0.5 (0.6) | 3 | 36 (worst 36) | 51 | 0 | PASS |
| pinch-full-range | 578.56 | 0.1 | 0.8 (0.8) | 19.2 | 397 (worst 399) | 180 | 260 | PASS |
| fling-50 | 360.86 | 0 | 0.4 (0.4) | 2.2 | 11 (worst 14) | 40 | 221 | PASS |
| drag-50-selected | 606.48 | 0.2 | 0.3 (0.4) | 0.9 | 0 (worst 0) | 12 | 43 | PASS |
| drag-50-store-move-control | 65.98 | 11.7 | 29.1 (31.3) | 45.6 | 3655 (worst 3704) | 12 | 43 | control |

During `drag-50-selected` the transient layer drew up to 49 elements a frame on the overlay; after the drop the tiles settled in 2 frames, rastering 24 tiles (10 ms).

## 10,000 elements

Load 412.8 ms (add 308.3 ms, view 104.5 ms); encoded state 1.582 MiB; hit test 0.066 ms; rbush query 1.9936 ms; first paint of the fitted view 108 ms in 2 frames.

| Scenario | fps (uncapped) | work p50 ms | work p95 ms (median, worst) | work max ms | tiles rastered | tiles cached | DOM nodes | Gate |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pan-100 | 215.68 | 0.4 | 0.7 (0.8) | 15 | 34 (worst 34) | 46 | 133 | PASS |
| pan-25 | 1538.04 | 0.1 | 0.2 (0.2) | 18.2 | 34 (worst 34) | 49 | 260 | PASS |
| pan-10-all-visible | 2328.46 | 0.1 | 1.1 (1.1) | 4.8 | 36 (worst 36) | 51 | 0 | PASS |
| pinch-full-range | 211 | 0.2 | 3.4 (3.4) | 35 | 413 (worst 417) | 180 | 260 | PASS |
| fling-50 | 323.69 | 0 | 1 (1) | 2.7 | 11 (worst 12) | 40 | 260 | PASS |
| drag-50-selected | 505.72 | 0.4 | 0.5 (0.5) | 1.3 | 0 (worst 0) | 12 | 124 | PASS |
| drag-50-store-move-control | 46.29 | 15 | 33.3 (35.1) | 53.3 | 1647 (worst 1781) | 12 | 123 | control |

During `drag-50-selected` the transient layer drew up to 48 elements a frame on the overlay; after the drop the tiles settled in 2 frames, rastering 4 tiles (1 ms).

The spike's drag on the GPU path failed with work p95 47 ms (47 to 51) and 3,400 to 3,500 tiles rastered in 6 s; its software path read 12.5 ms. `drag-50-store-move-control` repeats the spike's way of dragging (a store write every frame) as a control, not a gate.

**Not measured here:** display-paced 60 fps on a real display, the S25 Ultra's 50 fps, and anything on a device (OWED-LIVE-PASS).
