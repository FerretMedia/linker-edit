package cool.linker.edit.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.time.Duration.Companion.seconds

class RetryPolicyTest {
    @Test
    fun backsOffUpToTenSeconds() {
        val retry = RetryPolicy()
        assertEquals(listOf(1, 2, 4, 8, 10, 10).map { it.seconds }, (1..6).map { retry.delay(it) })
        // A host that stays away all day: still every 10 seconds.
        assertEquals(10.seconds, retry.delay(10_000))
    }
}
