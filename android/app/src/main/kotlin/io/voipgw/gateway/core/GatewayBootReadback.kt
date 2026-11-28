package io.voipgw.gateway.core

import android.annotation.TargetApi
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.provider.Settings
import java.util.UUID

internal object GatewayBootReadback {
    private var journal: BootStartJournal? = null

    @Synchronized private fun forApp(context: Context): BootStartJournal = journal ?: BootStartJournal(
        PreferencesStore(context.applicationContext.getSharedPreferences("gateway_boot_start_v1", Context.MODE_PRIVATE)),
        { UUID.randomUUID().toString() }
    ).also { journal = it }

    internal fun current(context: Context, bindingId: String): BootStartJournal.Snapshot? = try {
        forApp(context).snapshot(bindingId, bootCount(context))
    } catch (_: RuntimeException) { BootStartJournal.Snapshot(BootStartJournal.Outcome.UNCONFIRMED, null) }

    /** When the epoch is unreadable, do not automatically replay a possibly current boot request from Activity. */
    internal fun mayAutoStartFromLauncher(context: Context, bindingId: String): Boolean =
        current(context, bindingId)?.let { it.sameBoot == false } ?: true

    internal fun begin(context: Context, bindingId: String): BootStartJournal.Receipt? = try {
        forApp(context).begin(bindingId, bootCount(context))
    } catch (_: RuntimeException) { null }

    internal fun finish(context: Context, pending: BootStartJournal.Receipt, outcome: BootStartJournal.Outcome) {
        try { forApp(context).finish(pending, outcome) } catch (_: RuntimeException) { }
    }

    private fun bootCount(context: Context): Int? = if (Build.VERSION.SDK_INT >= 24) {
        try { Api24.bootCount(context).takeIf { it >= 0 } } catch (_: RuntimeException) { null }
    } else null

    @TargetApi(24)
    private object Api24 {
        fun bootCount(context: Context): Int = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    }

    private class PreferencesStore(private val prefs: SharedPreferences) : BootStartJournal.Store {
        override fun read(): BootStartJournal.Receipt? {
            val values = prefs.all
            if (values.isEmpty()) return null
            val bindingId = (values["binding"] as? String)?.takeIf { it.isNotBlank() } ?: error("Invalid boot record")
            val attemptId = (values["attempt"] as? String)?.takeIf { it.isNotBlank() } ?: error("Invalid boot record")
            val outcome = BootStartJournal.Outcome.valueOf(values["outcome"] as? String ?: error("Invalid boot record"))
            val rawBoot = values["boot"] as? Int ?: error("Invalid boot record")
            check(rawBoot >= -1)
            return BootStartJournal.Receipt(bindingId, attemptId, rawBoot.takeIf { it >= 0 }, outcome)
        }

        override fun write(receipt: BootStartJournal.Receipt): Boolean = prefs.edit()
            .putString("binding", receipt.bindingId)
            .putString("attempt", receipt.attemptId)
            .putInt("boot", receipt.bootCount ?: -1)
            .putString("outcome", receipt.outcome.name)
            .commit()
    }
}
