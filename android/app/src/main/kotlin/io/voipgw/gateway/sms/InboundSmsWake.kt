package io.voipgw.gateway.sms

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import io.voipgw.gateway.core.Credentials
import io.voipgw.gateway.core.GatewayService
import io.voipgw.gateway.core.Outbox
import java.util.UUID

/** A short-lived, process-local, single-use grant. No timer, alarm or automatic retry. */
internal class InboundSmsWakeGate {
    data class Grant(val bindingId: String, val eventId: String, val consent: String, val issuedAt: Long)
    private var pending: Grant? = null
    private var lastElapsed: Long? = null

    @Synchronized fun admit(bindingId: String, eventId: String, consent: String, elapsed: Long, wallTime: Long,
                            previousAttempt: () -> Long, persistAttempt: (Long) -> Boolean): Grant? {
        if (bindingId.isBlank() || eventId.isBlank() || consent.isBlank() || elapsed < 0 || wallTime <= 0) return null
        if (pending?.let { fresh(it, elapsed) } == true) return null
        if (lastElapsed?.let { elapsed < it || elapsed - it < 60_000L } == true) return null
        pending = null
        val last = previousAttempt()
        // A backwards wall clock cannot bypass the persistent spacing across process restarts.
        if (last < 0 || last > wallTime || (last != 0L && wallTime - last < 60_000L)) return null
        // A failed write may have taken effect; space out all subsequent attempts in this process.
        lastElapsed = elapsed
        if (!persistAttempt(wallTime)) return null
        return Grant(bindingId, eventId, consent, elapsed).also { pending = it }
    }

    @Synchronized fun consume(bindingId: String, eventId: String, elapsed: Long): Grant? {
        val grant = pending ?: return null
        if (grant.bindingId != bindingId || grant.eventId != eventId) return null
        pending = null
        return grant.takeIf { fresh(it, elapsed) }
    }

    @Synchronized fun cancel(grant: Grant) { if (pending === grant) pending = null }
    @Synchronized fun revoke() { pending = null }
    private fun fresh(grant: Grant, elapsed: Long): Boolean = elapsed >= grant.issuedAt && elapsed - grant.issuedAt < 15_000L
}

/** SMS intake can ask Android for a foreground start; it cannot override platform policy. */
internal object InboundSmsWake {
    private const val BINDING = "inbound_sms_wake_binding"
    private const val CONSENT = "inbound_sms_wake_consent"
    private const val LAST_ATTEMPT = "inbound_sms_wake_attempt_at"
    private val gate = InboundSmsWakeGate()
    @Volatile private var consentUnconfirmed = false

    private fun preferences(context: Context) = context.getSharedPreferences("gateway", Context.MODE_PRIVATE)

    private fun consent(context: Context, bindingId: String): String? {
        if (consentUnconfirmed) return null
        val prefs = preferences(context)
        return if (prefs.getString(BINDING, null) == bindingId) prefs.getString(CONSENT, null)?.takeIf { it.isNotBlank() } else null
    }
    internal fun enabledFor(context: Context, bindingId: String): Boolean? =
        try { if (consentUnconfirmed) null else consent(context, bindingId) != null } catch (_: RuntimeException) { null }

    /** Activity only: a new binding requires a new explicit opt-in. */
    @Synchronized internal fun setEnabled(context: Context, bindingId: String, enabled: Boolean): Boolean {
        val app = context.applicationContext
        if (Credentials(app).fence.startBindingId() != bindingId) return false
        consentUnconfirmed = true
        gate.revoke()
        return try {
            val prefs = preferences(app)
            val token = if (enabled) UUID.randomUUID().toString() else null
            val edit = prefs.edit()
            if (token == null) edit.remove(BINDING).remove(CONSENT)
            else edit.putString(BINDING, bindingId).putString(CONSENT, token)
            val saved = edit.commit() && (if (token == null) !prefs.contains(BINDING) && !prefs.contains(CONSENT)
                else prefs.getString(BINDING, null) == bindingId && prefs.getString(CONSENT, null) == token)
            if (saved) consentUnconfirmed = false
            saved
        } catch (_: RuntimeException) { false }
    }

    private fun currentConsent(app: Context, bindingId: String): String? {
        if (preferences(app).getBoolean("paused", false) ||
            app.packageManager.checkPermission(Manifest.permission.RECEIVE_SMS, app.packageName) != PackageManager.PERMISSION_GRANTED ||
            Credentials(app).fence.startBindingId() != bindingId) return null
        return consent(app, bindingId)
    }

    internal fun request(context: Context, committed: Outbox.CommittedInboundSms) {
        val bindingId = committed.bindingId ?: return
        val app = context.applicationContext
        var issued: InboundSmsWakeGate.Grant? = null
        try {
            val consent = currentConsent(app, bindingId) ?: return
            val prefs = preferences(app)
            val grant = gate.admit(bindingId, committed.eventId, consent, SystemClock.elapsedRealtime(), System.currentTimeMillis(),
                previousAttempt = { prefs.getLong(LAST_ATTEMPT, 0L) },
                persistAttempt = { at -> prefs.edit().putLong(LAST_ATTEMPT, at).commit() && prefs.getLong(LAST_ATTEMPT, 0L) == at }
            ) ?: return
            issued = grant
            if (currentConsent(app, bindingId) != grant.consent) { gate.cancel(grant); return }
            val intent = GatewayService.inboundSmsStartIntent(app, grant.bindingId, grant.eventId)
            val accepted = if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
            if (accepted == null) gate.cancel(grant)
        } catch (_: RuntimeException) {
            // Denial or uncertainty leaves the event queued, with no fallback or retry.
            issued?.let(gate::cancel)
        }
    }

    internal fun mayStart(context: Context, bindingId: String, eventId: String?, outbox: Outbox): Boolean {
        val id = eventId ?: return false
        val grant = gate.consume(bindingId, id, SystemClock.elapsedRealtime()) ?: return false
        return try {
            currentConsent(context.applicationContext, bindingId) == grant.consent && outbox.hasPendingInboundSms(bindingId, id)
        } catch (_: RuntimeException) { false }
    }
}
