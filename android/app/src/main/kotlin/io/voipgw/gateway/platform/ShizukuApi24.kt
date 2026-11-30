package io.voipgw.gateway.platform

import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import io.voipgw.gateway.platform.ShizukuPermission.State
import rikka.shizuku.Shizuku

/** Only load this class after checking SDK >= 24 (the API artifact minimum). */
internal object ShizukuApi24 {
    fun pingBinder(): Boolean = Shizuku.pingBinder()

    // The heartbeat never initializes or invokes the permission monitor.
    object Permissions {
        private val main = Handler(Looper.getMainLooper())
        private val attempts = ShizukuPermissionAttempts()
        private val observers = mutableSetOf<() -> Unit>()
        private var listenersReady: Boolean? = null
        private var readyBinder: IBinder? = null

        private val received = Shizuku.OnBinderReceivedListener {
            val receivedBinder = readShizuku { Shizuku.getBinder() }
            main.post {
                if (receivedBinder != null && readShizuku { isCurrentAndLive(receivedBinder) } == true) {
                    readyBinder = receivedBinder
                }
                binderChanged()
            }
        }
        private val dead = Shizuku.OnBinderDeadListener { main.post { binderChanged() } }
        private val permission = Shizuku.OnRequestPermissionResultListener { code, _ ->
            main.post {
                val binder = readShizuku { Shizuku.getBinder()?.takeIf(::isCurrentAndLive) }
                if (binder != null && attempts.complete(binder, code)) publish()
            }
        }

        private data class Snapshot(val state: State, val binder: IBinder? = null)

        fun observe(context: Context, observer: (State) -> Unit): () -> Unit {
            val app = context.applicationContext
            val refresh = { observer(snapshot(app).state) }
            ensureListeners()
            refresh()
            observers.add(refresh)
            return { observers.remove(refresh) }
        }

        fun requestFromUser(context: Context) {
            if (observers.isEmpty()) return
            val snapshot = snapshot(context)
            val binder = snapshot.binder
            if (snapshot.state == State.NOT_GRANTED && binder != null) {
                attempts.begin(binder)?.also { code ->
                    if (readyBinder !== binder || readShizuku { isCurrentAndLive(binder) } != true) {
                        attempts.complete(binder, code) // No request was issued.
                    } else if (readShizuku { Shizuku.requestPermission(code); true } != true) {
                        // Submission may have happened before the error; keep this attempt, do not retry.
                        attempts.uncertain(code)
                    }
                }
            }
            publish()
        }

        private fun ensureListeners() {
            if (listenersReady != null) return
            // Keep the library listeners for the process so a result during pause or rotation can
            // settle the same attempt. Only the foreground UI subscription holds an Activity.
            listenersReady = readShizuku {
                Shizuku.addBinderReceivedListenerSticky(received)
                Shizuku.addBinderDeadListener(dead)
                Shizuku.addRequestPermissionResultListener(permission)
                true
            } == true
            if (listenersReady != true) {
                readShizuku { Shizuku.removeBinderReceivedListener(received) }
                readShizuku { Shizuku.removeBinderDeadListener(dead) }
                readShizuku { Shizuku.removeRequestPermissionResultListener(permission) }
            }
        }

        private fun binderChanged() {
            // A delayed death event does not invalidate a different, currently received Binder.
            readShizuku { retainFor(Shizuku.getBinder()) }
            publish()
        }

        private fun retainFor(binder: IBinder?) {
            if (readyBinder !== binder) readyBinder = null
            attempts.retainFor(binder)
        }

        private fun publish() = observers.toList().forEach { it() }

        private fun isCurrentAndLive(binder: IBinder): Boolean =
            Shizuku.getBinder() === binder && binder.pingBinder() && Shizuku.getBinder() === binder

        private fun snapshot(context: Context): Snapshot {
            when (ShizukuObservation.managerInstalled(context)) {
                false -> return Snapshot(State.NOT_INSTALLED)
                null -> return Snapshot(State.UNKNOWN)
                true -> Unit
            }
            if (listenersReady != true) return Snapshot(State.UNKNOWN)
            return readShizuku {
                val binder = Shizuku.getBinder()
                retainFor(binder)
                if (binder == null || !isCurrentAndLive(binder)) return Snapshot(State.BINDER_UNOBSERVED)
                // pingBinder can succeed before the library has attached this process.
                if (readyBinder !== binder) return Snapshot(State.UNKNOWN)
                val state = if (Shizuku.isPreV11()) State.LEGACY_SERVER else when (Shizuku.getVersion()) {
                    in 1..10 -> State.LEGACY_SERVER
                    in 11..Int.MAX_VALUE -> permissionState(binder)
                    else -> State.UNKNOWN
                }
                if (!isCurrentAndLive(binder)) return Snapshot(State.BINDER_UNOBSERVED)
                Snapshot(state, binder)
            } ?: Snapshot(State.UNKNOWN)
        }

        // checkSelfPermission can return a cached positive result. This is library-reported UI
        // state, not a fresh server attestation or permission for any gateway operation.
        private fun permissionState(binder: IBinder): State = when (Shizuku.checkSelfPermission()) {
            PackageManager.PERMISSION_GRANTED -> State.GRANTED
            PackageManager.PERMISSION_DENIED -> when (attempts.stateFor(binder)) {
                ShizukuPermissionAttempts.State.PENDING -> State.REQUEST_PENDING
                ShizukuPermissionAttempts.State.UNKNOWN -> State.REQUEST_UNKNOWN
                null -> if (Shizuku.shouldShowRequestPermissionRationale()) State.MANAGE_IN_SHIZUKU else State.NOT_GRANTED
            }
            else -> State.UNKNOWN
        }
    }
}
