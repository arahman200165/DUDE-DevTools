package expo.modules.dudedevtoolssecurescreen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A window that records its flag; `refuses` makes `setSecure` do nothing (a window that will not take the flag). */
private class FakeWindow(var flag: Boolean = false, var refuses: Boolean = false) : SecureWindow {
  val calls = mutableListOf<Boolean>()
  override fun setSecure(secure: Boolean) { calls.add(secure); if (!refuses) flag = secure }
  override fun isSecure(): Boolean = flag
}

/** The flag is set while any secure screen is open, cleared when the last leaves, never cleared by a nested screen leaving, put back on a new window, and every failure is reported as false (fail closed). */
class SecureScreenControllerTest {
  @Test fun acquireSetsTheFlagAndReleaseClearsIt() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    assertTrue(controller.acquire("vault:index"))
    assertTrue(window.isSecure())
    assertTrue(controller.release("vault:index"))
    assertFalse(window.isSecure())
    assertEquals(listOf(true, false), window.calls)
  }

  @Test fun twoNestedScreensDoNotClearEachOther() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    controller.acquire("vault:index")
    controller.acquire("vault:item")        // pushed above the list: acquires BEFORE the list releases
    controller.release("vault:index")
    assertTrue("the item screen still needs the flag", window.isSecure())
    assertEquals(1, controller.ownerCount())
    controller.release("vault:item")
    assertFalse(window.isSecure())
  }

  @Test fun anOwnerCountsOnceAndReleasingAnUnknownOwnerChangesNothing() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    controller.acquire("a"); controller.acquire("a")
    assertEquals(1, controller.ownerCount())
    assertEquals(listOf(true), window.calls)   // the second acquire did not touch the window
    assertTrue(controller.release("never-registered"))
    assertTrue(window.isSecure())
    controller.release("a")
    assertFalse(window.isSecure())
    assertTrue(controller.release("a"))        // a second release is a no-op
  }

  @Test fun aRecreatedActivityGetsTheFlagBack() {
    var window = FakeWindow()
    val controller = SecureScreenController { window }
    controller.acquire("vault:unlock")
    window = FakeWindow()                      // the activity was recreated: a new window without the flag
    assertFalse(window.isSecure())
    assertTrue(controller.reapply())
    assertTrue(window.isSecure())
  }

  @Test fun reapplyClearsTheFlagOnANewWindowWhenNoScreenIsSecure() {
    val window = FakeWindow(flag = true)
    val controller = SecureScreenController { window }
    assertTrue(controller.reapply())
    assertFalse(window.isSecure())
  }

  @Test fun failureIsReportedSoTheScreenStaysHidden() {
    val refusing = FakeWindow(refuses = true)
    assertFalse("a window that will not take the flag", SecureScreenController { refusing }.acquire("vault:index"))
    assertFalse("no window at all", SecureScreenController { null }.acquire("vault:index"))
    val controller = SecureScreenController { null }
    assertTrue("with nothing registered, no window is fine", controller.reapply())
  }

  @Test fun anInvalidOwnerIsRefusedAndRegistersNothing() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    for (owner in listOf("", " ", "has space", "x".repeat(65), "<script>", "a/b")) assertFalse(owner, controller.acquire(owner))
    assertEquals(0, controller.ownerCount())
    assertFalse(window.isSecure())
    assertTrue(window.calls.isEmpty())
  }

  @Test fun theNumberOfOwnersIsBounded() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    for (i in 1..SecureScreenController.MAX_OWNERS) assertTrue(controller.acquire("o$i"))
    assertFalse(controller.acquire("one-too-many"))
    assertEquals(SecureScreenController.MAX_OWNERS, controller.ownerCount())
    assertTrue(controller.acquire("o1"))       // an owner already registered is not "new"
  }

  @Test fun releaseAllClearsTheFlagAndTheOwners() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    controller.acquire("a"); controller.acquire("b")
    controller.releaseAll()
    assertEquals(0, controller.ownerCount())
    assertFalse(window.isSecure())
  }

  @Test fun clearingAnotherOwnersWindowFailureIsReported() {
    val window = FakeWindow()
    val controller = SecureScreenController { window }
    controller.acquire("a")
    window.refuses = true
    assertFalse("the flag stayed on although nothing needs it: reported, and on is the safe direction", controller.release("a"))
    assertTrue(window.isSecure())
  }
}
