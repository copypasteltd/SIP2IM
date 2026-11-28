package io.voipgw.gateway.platform

import android.content.Context
import android.os.Build

/** Local permission UI only. Does not configure or start the gateway. Call on the main thread. */
internal object ShizukuPermission {
    enum class State {
        UNSUPPORTED, NOT_INSTALLED, BINDER_UNOBSERVED, LEGACY_SERVER, UNKNOWN,
        NOT_GRANTED, MANAGE_IN_SHIZUKU, REQUEST_PENDING, REQUEST_UNKNOWN, GRANTED,
    }

    /** Observe while the UI is foreground; the returned closure releases the UI subscription. */
    fun observe(context: Context, observer: (State) -> Unit): () -> Unit {
        if (Build.VERSION.SDK_INT < 24) {
            observer(State.UNSUPPORTED)
            return {}
        }
        val unsubscribe = readShizuku { ShizukuApi24.Permissions.observe(context, observer) }
        if (unsubscribe != null) return unsubscribe
        observer(State.UNKNOWN)
        return {}
    }

    /** Call only from an explicit foreground user action. */
    fun requestFromUser(context: Context) {
        if (Build.VERSION.SDK_INT >= 24) readShizuku { ShizukuApi24.Permissions.requestFromUser(context) }
    }
}
