package expo.modules.dudedevtoolsalarms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

/** The boot and alarm path end to end over fakes: restore, idempotence, the content-free notification, the denied path, and the exclusions. */
class ReminderSweepTest {
  private val itemA = "0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a01"
  private val itemB = "0198a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a02"
  private val now = Fixtures.ms("2026-12-18T12:00:00.000Z")
  private fun row(id: String, item: String, at: String, type: String = "task", state: String = "pending", trashed: String? = null, archived: Boolean = false, conflict: String? = null) =
    ReminderRow(id, item, type, "due", at, state, null, trashed, archived, conflict)

  private class Rig(val source: FakeSource, val port: FakeAlarmPort = FakeAlarmPort(), val notifier: FakeNotifier = FakeNotifier(), val state: ReminderState = ReminderState(MemoryStore()), var clock: Long) {
    val scheduler = AlarmScheduler(port, 35) { true }
    fun sweep() = ReminderSweep(source, state, scheduler, notifier, { clock }, { ZoneId.of("UTC") }).run()
  }

  @Test fun bootRestoresFutureAlarmsAndAnnouncesWhatCameDueWhileOffInOneNotification() {
    val rig = Rig(FakeSource(listOf(row("rem:past1", itemA, "2026-12-18T09:00:00.000Z"), row("rem:past2", itemB, "2026-12-18T10:00:00.000Z"), row("rem:soon", itemA, "2026-12-18T13:00:00.000Z"))), clock = now)
    val result = rig.sweep()
    assertEquals(listOf("rem:soon"), rig.port.armed.keys.toList())
    assertEquals(1, rig.notifier.posted.size)
    val n = rig.notifier.posted[0]
    assertEquals("2 reminders are due", n.text)
    assertEquals("DUDE-DevTools", n.title)
    assertEquals("/savesphere/reminders", n.deepLink)
    assertTrue(result.posted)
    assertEquals(2, result.announced)
  }

  @Test fun theSweepIsIdempotentARepeatedBroadcastArmsTheSameAndAnnouncesNothingTwice() {
    val rig = Rig(FakeSource(listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z"), row("rem:soon", itemA, "2026-12-18T13:00:00.000Z"))), clock = now)
    rig.sweep()
    val armedAfterFirst = LinkedHashMap(rig.port.armed)
    val again = rig.sweep()
    assertEquals(1, rig.notifier.posted.size)
    assertFalse(again.posted)
    assertEquals(armedAfterFirst, rig.port.armed)
    // A reminder the app snoozed to a new instant is new news.
    rig.source.rows = listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z").copy(state = "snoozed", snoozedUntil = "2026-12-18T11:30:00.000Z"))
    assertTrue(rig.sweep().posted)
    assertEquals(2, rig.notifier.posted.size)
  }

  @Test fun anOneReminderNotificationOpensThatItemAndNeverNamesItsContent() {
    val rig = Rig(FakeSource(listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z"))), clock = now)
    rig.sweep()
    val n = rig.notifier.posted.single()
    assertEquals("1 reminder is due", n.text)
    assertEquals("/savesphere/$itemA", n.deepLink)
    assertTrue(NotifyDeepLink.isValid(n.deepLink))
  }

  @Test fun deniedPermissionLogsNothingElseCountsLocallyAndNeverThrows() {
    val rig = Rig(FakeSource(listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z"), row("rem:soon", itemA, "2026-12-18T13:00:00.000Z"))), notifier = FakeNotifier(allowed = false), clock = now)
    val result = rig.sweep()
    assertTrue(result.denied)
    assertFalse(result.posted)
    assertEquals(0, rig.notifier.posted.size)
    assertEquals(1, rig.state.deniedCount)
    // The alarms are still armed, so granting later works and the in-app overdue state is the safety net.
    assertEquals(listOf("rem:soon"), rig.port.armed.keys.toList())
    // Not announced while denied: after the owner grants it, the next sweep announces.
    rig.notifier.allowed = true
    assertTrue(rig.sweep().posted)
  }

  @Test fun vaultTrashedArchivedAndConflictedItemsAreNeverScheduledOrAnnounced() {
    val rig = Rig(FakeSource(listOf(
      row("rem:vault", itemA, "2026-12-18T13:00:00.000Z", type = "vault-note"), row("rem:vault-past", itemA, "2026-12-18T09:00:00.000Z", type = "vault-login"),
      row("rem:trash", itemB, "2026-12-18T13:00:00.000Z", trashed = "2026-12-17T00:00:00.000Z"), row("rem:trash-past", itemB, "2026-12-18T09:00:00.000Z", trashed = "2026-12-17T00:00:00.000Z"),
      row("rem:arch", itemB, "2026-12-18T13:00:00.000Z", archived = true), row("rem:conf", itemB, "2026-12-18T13:00:00.000Z", conflict = itemA),
    )), clock = now)
    val result = rig.sweep()
    assertTrue(rig.port.armed.isEmpty())
    assertTrue(rig.notifier.posted.isEmpty())
    assertEquals(0, result.armed)
    assertEquals(0, result.due)
  }

  @Test fun thePreferencesDecide() {
    val rows = listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z"), row("rem:soon", itemA, "2026-12-18T13:00:00.000Z"))
    val paused = Rig(FakeSource(rows, """{"pauseAll":true}"""), clock = now)
    paused.sweep()
    assertTrue(paused.port.armed.isEmpty() && paused.notifier.posted.isEmpty())
    val quiet = Rig(FakeSource(rows, """{"quietHours":{"enabled":true,"start":"11:00","end":"14:00"}}"""), clock = now)
    quiet.sweep()
    // `now` is inside the window: nothing is announced, everything waits for 14:00.
    assertTrue(quiet.notifier.posted.isEmpty())
    assertEquals(setOf("rem:past", "rem:soon"), quiet.port.armed.keys)
    assertEquals(Fixtures.ms("2026-12-18T14:00:00.000Z"), quiet.port.armed["rem:past"]!!.second)
    // At 14:00 the alarm fires and the deferred reminders are announced together.
    quiet.clock = Fixtures.ms("2026-12-18T14:00:00.000Z")
    assertEquals("2 reminders are due", quiet.sweep().let { quiet.notifier.posted.single().text })
  }

  @Test fun anUnreadableReplicaFallsBackToTheAlarmsThisModuleArmed() {
    val source = FakeSource(listOf(row("rem:soon", itemA, "2026-12-18T12:30:00.000Z")))
    val rig = Rig(source, clock = now)
    rig.sweep()
    assertEquals(setOf("rem:soon"), rig.port.armed.keys)
    source.rows = null
    rig.clock = Fixtures.ms("2026-12-18T12:31:00.000Z")
    val result = rig.sweep()
    assertTrue(result.posted)
    assertEquals("1 reminder is due", rig.notifier.posted.single().text)
    // Nothing is known about the item, so the link opens the list.
    assertEquals("/savesphere/reminders", rig.notifier.posted.single().deepLink)
  }

  @Test fun theArmedSetIsBoundedToTheNearest64() {
    val rows = (0 until 100).map { row("rem:${it.toString().padStart(3, '0')}", itemA, java.time.Instant.ofEpochMilli(now + (it + 1) * 60_000L).toString()) }
    val rig = Rig(FakeSource(rows), clock = now)
    rig.sweep()
    assertEquals(64, rig.port.armed.size)
    assertTrue(rig.port.armed.containsKey("rem:063"))
    assertFalse(rig.port.armed.containsKey("rem:064"))
  }

  @Test fun taskCardAndReviewAlarmsAreArmedAndAnnouncedByCountOnly() {
    val rig = Rig(FakeSource(emptyList()), clock = now)
    rig.state.setNudges(listOf(
      NudgeItem("due:task:1", Fixtures.ms("2026-12-18T13:00:00.000Z"), "task", 1, itemA),
      NudgeItem("due:cards:2", Fixtures.ms("2026-12-18T15:00:00.000Z"), "cards", 4, null),
    ))
    rig.sweep()
    assertEquals(setOf("due:task:1", "due:cards:2"), rig.port.armed.keys)
    assertTrue(rig.notifier.posted.isEmpty())
    rig.clock = Fixtures.ms("2026-12-18T13:00:00.000Z")
    rig.sweep()
    assertEquals("1 task is due today", rig.notifier.posted.single().text)
    assertEquals("/savesphere/$itemA", rig.notifier.posted.single().deepLink)
    // A repeated broadcast announces nothing twice.
    assertFalse(rig.sweep().posted)
    rig.clock = Fixtures.ms("2026-12-18T15:00:00.000Z")
    rig.sweep()
    assertEquals("5 things need your attention", rig.notifier.posted.last().text)
    assertEquals("/app", rig.notifier.posted.last().deepLink)
  }

  @Test fun aReminderAndATaskComingDueTogetherShareOneNotification() {
    val rig = Rig(FakeSource(listOf(row("rem:past", itemA, "2026-12-18T09:00:00.000Z"))), clock = now)
    rig.state.setNudges(listOf(NudgeItem("due:task:1", now, "task", 2, null)))
    rig.sweep()
    assertEquals("3 things need your attention", rig.notifier.posted.single().text)
  }

  @Test fun theAnnouncedSetIsBounded() {
    val state = ReminderState(MemoryStore())
    state.markAnnounced((0 until 400).associate { "rem:$it" to it.toLong() })
    assertTrue(state.isAnnounced("rem:399", 399))
    assertFalse("the oldest are dropped", state.isAnnounced("rem:0", 0))
    assertFalse("a different instant is new news", state.isAnnounced("rem:399", 400))
  }

  @Test fun theExactOptInAndTheArmedSetSurviveInTheStore() {
    val store = MemoryStore()
    ReminderState(store).apply { exactOptIn = true; setArmed(listOf(ArmItem("rem:a", 5))) }
    assertTrue(ReminderState(store).exactOptIn)
    assertEquals(listOf(ArmItem("rem:a", 5)), ReminderState(store).armed())
  }
}
