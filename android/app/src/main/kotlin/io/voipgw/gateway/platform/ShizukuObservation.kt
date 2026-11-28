package io.voipgw.gateway.platform

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Wire observation only: a live Binder means reachable, not authorized or ready for calls. */
object ShizukuObservation {
    fun state(context: Context): String? {
        if (Build.VERSION.SDK_INT < 24) return "unsupported"
        return when (managerInstalled(context)) {
            false -> "not_installed"
            true -> if (readShizuku { ShizukuApi24.pingBinder() } == true) "running" else null
            null -> null
        }
    }

    internal fun managerInstalled(context: Context): Boolean? = try {
        context.packageManager.getPackageInfo("moe.shizuku.privileged.api", 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    } catch (_: RuntimeException) {
        null
    }
}

// A library/IPC failure is inconclusive; never turn it into a grant or a stopped observation.
internal inline fun <T> readShizuku(read: () -> T): T? = try {
    read()
} catch (_: RuntimeException) {
    null
} catch (_: LinkageError) {
    null
}
