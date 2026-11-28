package io.voipgw.gateway.platform

import android.annotation.TargetApi
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build

/** A bounded, local read of Android's own exit history; no capture, persistence, or upload. */
internal object ProcessExitHistory {
    const val MIN_SDK = 30
    const val MAX_RECORDS = 8
    const val LOOKBACK_DAYS = 7
    private const val LOOKBACK_MILLIS = LOOKBACK_DAYS * 24L * 60 * 60 * 1000

    enum class Reason { JAVA_CRASH, NATIVE_CRASH, ANR }

    sealed class Result {
        object Unsupported : Result()
        object AccessDenied : Result()
        object Unavailable : Result()
        object NotObserved : Result()
        data class Observed(val exitedAtMillis: Long, val reason: Reason) : Result()
    }

    internal data class Entry(val processName: String?, val timestampMillis: Long, val reasonCode: Int)

    fun read(context: Context): Result = read(
        sdk = Build.VERSION.SDK_INT,
        clock = { System.currentTimeMillis() },
        mainProcess = { context.applicationInfo.processName },
        load = { limit -> Api30.load(context, limit) },
    )

    internal fun read(
        sdk: Int,
        clock: () -> Long,
        mainProcess: () -> String?,
        load: (limit: Int) -> List<Entry>?,
    ): Result {
        if (sdk < MIN_SDK) return Result.Unsupported
        try {
            val name = mainProcess()?.takeIf { it.isNotBlank() } ?: return Result.Unavailable
            val now = clock()
            if (now <= 0) return Result.Unavailable
            val entries = load(MAX_RECORDS) ?: return Result.Unavailable
            var latest: Result.Observed? = null
            for (entry in entries.asSequence().take(MAX_RECORDS)) {
                if (entry.processName != name) continue
                val timestamp = entry.timestampMillis
                if (timestamp <= 0 || timestamp > now || now - timestamp > LOOKBACK_MILLIS) continue
                val reason = category(entry.reasonCode) ?: continue
                if (latest == null || timestamp > latest.exitedAtMillis) latest = Result.Observed(timestamp, reason)
            }
            return latest ?: Result.NotObserved
        } catch (_: SecurityException) {
            return Result.AccessDenied
        } catch (_: RuntimeException) {
            return Result.Unavailable
        } catch (_: LinkageError) {
            return Result.Unavailable
        }
    }

    // These reason codes are compile-time integer constants, not platform calls.
    private fun category(code: Int): Reason? = when (code) {
        ApplicationExitInfo.REASON_CRASH -> Reason.JAVA_CRASH
        ApplicationExitInfo.REASON_CRASH_NATIVE -> Reason.NATIVE_CRASH
        ApplicationExitInfo.REASON_ANR -> Reason.ANR
        else -> null
    }

    @TargetApi(30)
    private object Api30 {
        fun load(context: Context, limit: Int): List<Entry>? {
            val manager = context.getSystemService(ActivityManager::class.java) ?: return null
            // The app package is explicit. PID 0 includes its previous process instances.
            return manager.getHistoricalProcessExitReasons(context.packageName, 0, limit).take(limit).map {
                Entry(it.processName, it.timestamp, it.reason)
            }
        }
    }
}
