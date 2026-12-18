package expo.modules.dudedevtoolsalarms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The two timing tiers: inexact by default, exact only on the owner's opt-in with the permission (SDK 31 and later), a SecurityException falls back, stale alarms are cancelled. */
class AlarmSchedulerTest {
  private val items = listOf(ArmItem("rem:a", 1_000), ArmItem("rem:b", 2_000))

  @Test fun inexactIsTheDefaultEvenWhenExactWouldBeAllowed() {
    val port = FakeAlarmPort()
    val summary = AlarmScheduler(port, 35) { true }.arm(items, exactOptIn = false, previousIds = emptyList())
    assertEquals(listOf("inexact:rem:a", "inexact:rem:b"), port.calls)
    assertEquals(AlarmTier.INEXACT, summary.tier)
    assertEquals(0, summary.exact)
  }

  @Test fun optInWithoutThePermissionStaysInexactAndNeverCallsExact() {
    val port = FakeAlarmPort()
    val scheduler = AlarmScheduler(port, 35) { false }
    assertFalse(scheduler.exactAvailable())
    val summary = scheduler.arm(items, exactOptIn = true, previousIds = emptyList())
    assertTrue(port.calls.none { it.startsWith("exact:") })
    assertEquals(AlarmTier.INEXACT, summary.tier)
  }

  @Test fun optInWithThePermissionIsExact() {
    val port = FakeAlarmPort()
    val summary = AlarmScheduler(port, 35) { true }.arm(items, exactOptIn = true, previousIds = emptyList())
    assertEquals(listOf("exact:rem:a", "exact:rem:b"), port.calls)
    assertEquals(AlarmTier.EXACT, summary.tier)
  }

  @Test fun belowSdk31NoPermissionExistsSoOptInIsExactAndTheCheckIsNeverCalled() {
    val port = FakeAlarmPort()
    var asked = false
    val scheduler = AlarmScheduler(port, 30) { asked = true; false }
    assertTrue(scheduler.exactAvailable())
    assertEquals(AlarmTier.EXACT, scheduler.arm(items, true, emptyList()).tier)
    assertFalse("canScheduleExactAlarms() is API 31+", asked)
    // And without the opt-in it is inexact on every SDK.
    assertEquals(AlarmTier.INEXACT, AlarmScheduler(FakeAlarmPort(), 29) { true }.arm(items, false, emptyList()).tier)
  }

  @Test fun aSecurityExceptionFallsBackToInexactForThatAlarm() {
    val port = FakeAlarmPort(exactThrows = true)
    val summary = AlarmScheduler(port, 34) { true }.arm(items, exactOptIn = true, previousIds = emptyList())
    assertEquals(listOf("exact:rem:a", "inexact:rem:a", "exact:rem:b", "inexact:rem:b"), port.calls)
    assertEquals(2, summary.fellBack)
    assertEquals(2, summary.inexact)
    assertEquals(AlarmTier.INEXACT, summary.tier)
    assertEquals(setOf("rem:a", "rem:b"), port.armed.keys)
  }

  @Test fun alarmsNoLongerWantedAreCancelled() {
    val port = FakeAlarmPort()
    val scheduler = AlarmScheduler(port, 35) { false }
    scheduler.arm(items, false, emptyList())
    scheduler.arm(listOf(ArmItem("rem:b", 2_500), ArmItem("rem:c", 3_000)), false, previousIds = listOf("rem:a", "rem:b"))
    assertEquals(setOf("rem:b", "rem:c"), port.armed.keys)
    assertEquals(2_500L, port.armed["rem:b"]!!.second)
  }
}
