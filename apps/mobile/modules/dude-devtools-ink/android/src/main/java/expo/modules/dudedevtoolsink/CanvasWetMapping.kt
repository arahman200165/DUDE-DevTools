package expo.modules.dudedevtoolsink

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/**
 * The Kotlin mirror of `canvasWetLayerMapping` (`@dude-devtools/savesphere-canvas`, 32-SS4 Milestone 992 part B, PD-222, PD-233): plain Kotlin, no framework import, so the JVM tests pin it against the same
 * vectors as the TypeScript specs. The wet layer of the canvas draws in SCREEN space (the container's CSS pixels from the rect's top-left corner, brush `size * zoom`); the page converts the finished stroke with
 * the TypeScript mapping, which is the one that decides what is committed. This class decides only what native needs by itself:
 *  - the wet brush size (`wetBrushSize`: canvas units times the clamped zoom, in CSS pixels) while the committed size stays in canvas units;
 *  - whether the camera changed (`sameAs`): a stroke whose camera moved is cancelled, never committed under another viewport (the pen-down snapshot rule);
 *  - whether a screen point maps to a usable canvas point at all (`toCanvas`, rounded to the codec's 1/32 unit), so a damaged report cannot start a stroke that would commit garbage.
 * Rotation is 0 only: the canvas has no view rotation, so the mapping is scale and translation.
 */
object CanvasWet {
  const val ZOOM_MIN = 0.1
  const val ZOOM_MAX = 8.0
  const val MAX_PIXEL_RATIO = 8.0
  const val MIN_CANVAS_BRUSH = 0.05
  const val MAX_CANVAS_BRUSH = 640.0
  /** The ink codec's position quantum (PD-219). */
  const val POSITION_QUANTUM = 1.0 / 32.0
  const val TRANSLATION_STEP = 1.0 / 64.0
  const val SIZE_STEP = 1.0 / 1024.0
  /** The largest camera translation and canvas coordinate native accepts (the bridge's `BRIDGE_CANVAS_MAX_TRANSLATION`). */
  const val COORDINATE_LIMIT = 1e7

  fun clampZoom(zoom: Double): Double = min(ZOOM_MAX, max(ZOOM_MIN, zoom))

  private fun roundTo(v: Double, step: Double): Double = round(v / step) * step

  /** A canvas coordinate rounded to 1/32 unit (`-0` is `0`). Kotlin's `round` is half-up on the scaled value, like `Math.round`. */
  fun quantize(v: Double): Double {
    val r = floor(v / POSITION_QUANTUM + 0.5) * POSITION_QUANTUM
    return if (r == 0.0) 0.0 else r
  }

  /** The wet brush size in the container's CSS pixels for a brush size in canvas units: `size * zoom`, kept inside the library's brush range. */
  fun wetBrushSize(canvasSize: Double, zoom: Double): Float {
    if (!canvasSize.isFinite() || canvasSize <= 0.0 || !zoom.isFinite() || zoom <= 0.0) return DEFAULT_BRUSH_SIZE
    return (canvasSize * clampZoom(zoom)).toFloat().coerceIn(MIN_BRUSH_SIZE, MAX_BRUSH_SIZE)
  }

  /** A brush size in canvas units as it is committed: rounded to 1/1024 and kept in [MIN_CANVAS_BRUSH, MAX_CANVAS_BRUSH]. */
  fun committedSize(canvasSize: Double): Double {
    if (!canvasSize.isFinite() || canvasSize <= 0.0) return MIN_CANVAS_BRUSH
    return min(MAX_CANVAS_BRUSH, max(MIN_CANVAS_BRUSH, roundTo(canvasSize, SIZE_STEP)))
  }
}

/** The canvas camera prop: a canvas point is at `canvas * zoom + (tx, ty)` CSS pixels from the container rect's top-left corner. */
data class CanvasCamera(val tx: Double, val ty: Double, val zoom: Double)

/** The canvas view as the page reported it: the rect in the WebView's CSS pixels, the camera, and the pixel ratio (device pixels per CSS pixel, density times page zoom). */
data class CanvasView(val rect: InkRect, val pixelRatio: Double, val tx: Double, val ty: Double, val zoom: Double)

/** An integer device-pixel rect. */
data class DeviceRect(val x: Int, val y: Int, val width: Int, val height: Int)

class CanvasWetMapping private constructor(
  val view: CanvasView,
  /** The wet rect in whole device pixels, rounded OUTWARD (floor left and top, ceil right and bottom). */
  val deviceRect: DeviceRect,
  /** The clamped zoom. */
  val zoom: Double,
  /** Wet pixels per canvas unit: zoom times the pixel ratio. */
  val scale: Double,
  /** The translation of canvas units to wet pixels, kept to 1/64 device pixel (it carries the rect's sub-pixel residual). */
  val e: Double,
  val f: Double,
) {
  /**
   * A screen point (CSS pixels from the rect's top-left corner, as the wet stroke is built) as a canvas point rounded to 1/32 unit, or null when it is not finite or lies beyond
   * [CanvasWet.COORDINATE_LIMIT]. The wet pixel of the point is `rel * ratio + residual`, exactly what the page computes before `wetColumnsToCanvas`.
   */
  fun toCanvas(relX: Double, relY: Double): Pair<Double, Double>? {
    if (!relX.isFinite() || !relY.isFinite()) return null
    val ratio = view.pixelRatio
    val residualX = view.rect.x * ratio - floor(view.rect.x * ratio)
    val residualY = view.rect.y * ratio - floor(view.rect.y * ratio)
    val cx = (relX * ratio + residualX - e) / scale
    val cy = (relY * ratio + residualY - f) / scale
    if (!cx.isFinite() || !cy.isFinite() || abs(cx) > CanvasWet.COORDINATE_LIMIT || abs(cy) > CanvasWet.COORDINATE_LIMIT) return null
    return Pair(CanvasWet.quantize(cx), CanvasWet.quantize(cy))
  }

  /** Whether the other mapping places the wet view and its matrix identically (`sameWetMapping`): a camera that moved is not the same. */
  fun sameAs(other: CanvasWetMapping?): Boolean =
    other != null && deviceRect == other.deviceRect && view.pixelRatio == other.view.pixelRatio && scale == other.scale && e == other.e && f == other.f

  companion object {
    /** Null when any input is not finite, the rect has no area, the zoom is not positive, a translation is beyond the limit or the ratio is outside (0, 8]. */
    fun of(view: CanvasView?): CanvasWetMapping? {
      if (view == null || !view.rect.isValid) return null
      val ratio = view.pixelRatio
      if (!ratio.isFinite() || ratio <= 0.0 || ratio > CanvasWet.MAX_PIXEL_RATIO) return null
      if (!view.tx.isFinite() || !view.ty.isFinite() || !view.zoom.isFinite() || view.zoom <= 0.0) return null
      if (abs(view.tx) > CanvasWet.COORDINATE_LIMIT || abs(view.ty) > CanvasWet.COORDINATE_LIMIT) return null
      val x0 = floor(view.rect.x * ratio)
      val y0 = floor(view.rect.y * ratio)
      val x1 = ceil((view.rect.x + view.rect.width) * ratio)
      val y1 = ceil((view.rect.y + view.rect.height) * ratio)
      val zoom = CanvasWet.clampZoom(view.zoom)
      val scale = zoom * ratio
      val e = roundStep(view.tx * ratio + (view.rect.x * ratio - x0))
      val f = roundStep(view.ty * ratio + (view.rect.y * ratio - y0))
      return CanvasWetMapping(view, DeviceRect(x0.toInt(), y0.toInt(), (x1 - x0).toInt(), (y1 - y0).toInt()), zoom, scale, if (e == 0.0) 0.0 else e, if (f == 0.0) 0.0 else f)
    }

    private fun roundStep(v: Double): Double = round(v / CanvasWet.TRANSLATION_STEP) * CanvasWet.TRANSLATION_STEP
  }
}
