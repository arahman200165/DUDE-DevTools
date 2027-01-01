package expo.modules.dudedevtoolsalarms

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

/** The Kotlin twins agree with the portable TypeScript on every row of the generated golden tables (the node spec `alarm-golden.spec.ts` fails when a table drifts from the portable code). */
class GoldenTablesTest {
  @Test fun contentFreePayloadMatchesThePortableBuilder() {
    val table = Fixtures.json("notify-payload-golden.json") as JSONObject
    assertEquals(table.getString("listPath"), ReminderPayload.LIST_PATH)
    val rows = table.getJSONArray("rows")
    assertTrue(rows.length() > 10)
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      val label = "count=${row.getLong("count")} ids=${row.getString("idsName")}"
      val payload = ReminderPayload.build(row.getLong("count"), Fixtures.strings(row.getJSONArray("ids")))!!
      assertEquals(label, row.getString("title"), payload.title)
      assertEquals(label, row.getString("text"), payload.text)
      assertEquals(label, row.getString("publicText"), payload.publicText)
      assertEquals(label, row.getString("deepLink"), payload.deepLink)
      assertEquals(label, row.getInt("shownCount"), payload.count)
    }
  }

  @Test fun everyKindAndTheCombinedPayloadMatchThePortableBuilder() {
    val rows = (Fixtures.json("notify-payload-golden.json") as JSONObject).getJSONArray("kindRows")
    assertTrue(rows.length() > 8)
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      val name = row.getString("name")
      val countsDoc = row.getJSONObject("counts")
      val idsDoc = row.getJSONObject("ids")
      val counts = countsDoc.keys().asSequence().associateWith { countsDoc.getLong(it) }
      val ids = idsDoc.keys().asSequence().associateWith { Fixtures.strings(idsDoc.getJSONArray(it)) }
      val payload = ReminderPayload.buildAll(counts, ids)!!
      assertEquals(name, row.getString("text"), payload.text)
      assertEquals(name, row.getString("deepLink"), payload.deepLink)
      assertEquals(name, row.getInt("shownCount"), payload.count)
    }
  }

  @Test fun noCountIsNoPayload() {
    assertNull(ReminderPayload.build(0, emptyList()))
    assertNull(ReminderPayload.build(-3, emptyList()))
  }

  @Test fun thePayloadHasNoFieldThatCouldHoldContent() {
    // The type: a title, two fixed texts, a validated path and a count. Whatever an item id looks like, a non-id never reaches the link or the text.
    val hostile = ReminderPayload.build(1, listOf("SECRET-TITLE buy medication"))!!
    assertEquals(ReminderPayload.LIST_PATH, hostile.deepLink)
    assertFalse(hostile.text.contains("SECRET"))
    assertEquals("DUDE-DevTools", hostile.title)
  }

  @Test fun deepLinkValidatorAgreesWithThePortableRuleOnEveryString() {
    val table = Fixtures.json("deep-link-golden.json") as JSONObject
    for (path in Fixtures.strings(table.getJSONArray("accept"))) assertTrue("should accept <$path>", NotifyDeepLink.isValid(path))
    for (path in Fixtures.strings(table.getJSONArray("reject"))) assertFalse("should reject <$path>", NotifyDeepLink.isValid(path))
    assertFalse(NotifyDeepLink.isValid(null))
  }

  @Test fun plannerMatchesThePortablePlanOnEveryCase() {
    val cases = Fixtures.json("planner-golden.json") as JSONArray
    assertTrue(cases.length() >= 9)
    for (i in 0 until cases.length()) {
      val case = cases.getJSONObject(i)
      val name = case.getString("name")
      val prefsDoc = case.get("prefs")
      val prefs = NotifyPrefs.parse(if (prefsDoc == JSONObject.NULL) null else prefsDoc.toString())
      val plan = ReminderPlanner.plan(Fixtures.rows(case.getJSONArray("rows")), prefs, Fixtures.ms(case.getString("now")), ZoneId.of(case.getString("tz")))
      val expected = case.getJSONObject("expected")
      val expectedArm = expected.getJSONArray("arm")
      assertEquals("$name: arm ids", (0 until expectedArm.length()).map { expectedArm.getJSONObject(it).getString("id") }, plan.arm.map { it.id })
      assertEquals("$name: arm instants", (0 until expectedArm.length()).map { Fixtures.ms(expectedArm.getJSONObject(it).getString("at")) }, plan.arm.map { it.atMs })
      assertEquals("$name: due ids", Fixtures.strings(expected.getJSONArray("dueIds")), plan.dueIds)
      assertEquals("$name: due items", Fixtures.strings(expected.getJSONArray("dueItemIds")), plan.dueItemIds)
      assertEquals("$name: blocked", expected.getInt("blocked"), plan.blocked)
    }
  }
}
