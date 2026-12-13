package expo.modules.dudedevtoolsink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The vectors are the same numbers as `native-wet.spec.ts` (the TypeScript mapping decides what is committed; this one must agree where native uses it). */
class CanvasWetMappingTest {
  private fun view(x: Double = 0.0, y: Double = 56.0, w: Double = 400.0, h: Double = 700.0, ratio: Double = 2.0, tx: Double = -100.0, ty: Double = 40.0, zoom: Double = 1.5) =
    CanvasView(InkRect(x, y, w, h), ratio, tx, ty, zoom)

  private fun at(v: CanvasView, x: Double, y: Double): Pair<Double, Double> = CanvasWetMapping.of(v)!!.toCanvas(x, y)!!
  private fun q(v: Double) = Math.round(v * 32.0) / 32.0

  @Test fun screenPointsBecomeCanvasPointsAtSeveralZoomsAndPans() {
    val v = view()
    for (p in listOf(100.0 to 200.0, 130.0 to 210.0, 160.0 to 220.0)) {
      val (cx, cy) = at(v, p.first, p.second)
      assertEquals(q((p.first + 100.0) / 1.5), cx, 0.0)
      assertEquals(q((p.second - 40.0) / 1.5), cy, 0.0)
    }
    for (zoom in listOf(0.1, 0.5, 1.0, 3.0, 8.0)) {
      val w = view(x = 0.0, y = 0.0, ratio = 1.0, tx = 5.0, ty = -6.0, zoom = zoom)
      val (cx, cy) = at(w, 100.0, 100.0)
      assertEquals((100.0 - 5.0) / zoom, cx, 0.02)
      assertEquals((100.0 + 6.0) / zoom, cy, 0.02)
    }
  }

  @Test fun theSubPixelResidualOfARectOffADevicePixelIsApplied() {
    val v = view(x = 10.3, y = 56.7, ratio = 2.625, tx = -20.5, ty = 12.25, zoom = 2.0)
    val (cx, cy) = at(v, 50.0, 60.0)
    assertEquals((50.0 + 20.5) / 2.0, cx, 0.05)
    assertEquals((60.0 - 12.25) / 2.0, cy, 0.05)
    assertEquals(0.0, cx * 32.0 - Math.rint(cx * 32.0), 1e-9)
  }

  @Test fun roundingAtTheQuantisationBoundaryIsHalfUp() {
    val v = view(x = 0.0, y = 0.0, ratio = 1.0, tx = 0.0, ty = 0.0, zoom = 1.0)
    assertEquals(1.0 / 32.0, at(v, 1.0 / 64.0, 0.0).first, 0.0)
    assertEquals(2.0 / 32.0, at(v, 3.0 / 64.0, 0.0).first, 0.0)
    assertEquals(0.0, at(v, 0.01, 0.0).first, 0.0)
    assertEquals(0.0, at(v, -1.0 / 64.0, 0.0).first, 0.0)
    assertTrue(1.0 / at(v, -1.0 / 64.0, 0.0).first > 0.0)   // positive zero, never negative
    assertEquals(-1.0 / 32.0, at(v, -0.03, 0.0).first, 0.0)
    assertEquals(0.0, CanvasWet.quantize(-0.0), 0.0)
  }

  @Test fun theRectIsRoundedOutwardToDevicePixels() {
    val m = CanvasWetMapping.of(view(x = 10.3, y = 56.7, w = 100.25, h = 50.4, ratio = 2.0))!!
    assertEquals(DeviceRect(20, 113, 202, 102), m.deviceRect)
    assertEquals(DeviceRect(0, 112, 800, 1400), CanvasWetMapping.of(view())!!.deviceRect)
  }

  @Test fun translationIsKeptToASixtyFourthOfADevicePixelAndSameAsIgnoresJitterBelowIt() {
    val a = CanvasWetMapping.of(view(tx = -100.0))!!
    val b = CanvasWetMapping.of(view(tx = -100.0 + 1e-6))!!
    assertTrue(a.sameAs(b))
    assertFalse(a.sameAs(CanvasWetMapping.of(view(tx = -99.0))))
    assertFalse(a.sameAs(CanvasWetMapping.of(view(zoom = 1.6))))
    assertFalse(a.sameAs(CanvasWetMapping.of(view(w = 399.0))))
    assertFalse(a.sameAs(CanvasWetMapping.of(view(ratio = 3.0))))
    assertFalse(a.sameAs(null))
  }

  @Test fun zoomIsClampedToTheCanvasRange() {
    assertEquals(8.0, CanvasWetMapping.of(view(zoom = 80.0))!!.zoom, 0.0)
    assertEquals(0.1, CanvasWetMapping.of(view(zoom = 0.001))!!.zoom, 0.0)
    assertEquals(16.0, CanvasWetMapping.of(view(zoom = 8.0, ratio = 2.0))!!.scale, 0.0)
  }

  @Test fun hostileViewsGiveNoMapping() {
    assertNull(CanvasWetMapping.of(null))
    assertNull(CanvasWetMapping.of(view(w = 0.0)))
    assertNull(CanvasWetMapping.of(view(h = -4.0)))
    assertNull(CanvasWetMapping.of(view(ratio = 0.0)))
    assertNull(CanvasWetMapping.of(view(ratio = 8.5)))
    assertNull(CanvasWetMapping.of(view(zoom = Double.NaN)))
    assertNull(CanvasWetMapping.of(view(zoom = 0.0)))
    assertNull(CanvasWetMapping.of(view(zoom = -2.0)))
    assertNull(CanvasWetMapping.of(view(tx = Double.POSITIVE_INFINITY)))
    assertNull(CanvasWetMapping.of(view(ty = 1e9)))
    assertNull(CanvasWetMapping.of(view(x = Double.NaN)))
    assertNotNull(CanvasWetMapping.of(view(ratio = 8.0)))
  }

  @Test fun aNonFiniteOrHugeScreenPointHasNoCanvasPoint() {
    val m = CanvasWetMapping.of(view())!!
    assertNull(m.toCanvas(Double.NaN, 0.0))
    assertNull(m.toCanvas(0.0, Double.POSITIVE_INFINITY))
    assertNull(CanvasWetMapping.of(view(zoom = 0.1, ratio = 1.0))!!.toCanvas(1e9, 0.0))
    assertNotNull(m.toCanvas(0.0, 0.0))
  }

  @Test fun theWetBrushIsSizeTimesZoomWhileTheCommittedSizeStaysInCanvasUnits() {
    assertEquals(3.6f, CanvasWet.wetBrushSize(2.4, 1.5), 1e-6f)
    assertEquals(0.8f, CanvasWet.wetBrushSize(8.0, 0.1), 1e-6f)
    assertEquals(19.2f, CanvasWet.wetBrushSize(2.4, 8.0), 1e-5f)
    // the zoom is clamped like the mapping's, so a damaged zoom cannot make a huge or a zero brush
    assertEquals(19.2f, CanvasWet.wetBrushSize(2.4, 80.0), 1e-5f)
    assertEquals(MAX_BRUSH_SIZE, CanvasWet.wetBrushSize(600.0, 8.0), 0f)
    assertEquals(MIN_BRUSH_SIZE, CanvasWet.wetBrushSize(0.05, 0.1), 0f)
    assertEquals(DEFAULT_BRUSH_SIZE, CanvasWet.wetBrushSize(Double.NaN, 1.0), 0f)
    assertEquals(DEFAULT_BRUSH_SIZE, CanvasWet.wetBrushSize(2.0, -1.0), 0f)
    assertEquals(Math.round(2.4 * 1024) / 1024.0, CanvasWet.committedSize(2.4), 0.0)
    assertEquals(CanvasWet.MIN_CANVAS_BRUSH, CanvasWet.committedSize(0.0), 0.0)
    assertEquals(CanvasWet.MAX_CANVAS_BRUSH, CanvasWet.committedSize(1e6), 0.0)
    assertEquals(CanvasWet.MIN_CANVAS_BRUSH, CanvasWet.committedSize(Double.NaN), 0.0)
  }
}
