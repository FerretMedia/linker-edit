package cool.linker.edit.core

import kotlin.math.pow
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/** How long to wait before reconnecting: 1, 2, 4, 8, then every 10 seconds. */
class RetryPolicy(val first: Duration = 1.seconds, val max: Duration = 10.seconds) {
    /** [attempt] counts from 1. */
    fun delay(attempt: Int): Duration = minOf(max, first * 2.0.pow(maxOf(0, attempt - 1)))
}
