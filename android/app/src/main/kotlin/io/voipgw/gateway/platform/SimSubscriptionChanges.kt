package io.voipgw.gateway.platform

import android.Manifest
import android.annotation.TargetApi
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SubscriptionManager
import java.io.Closeable

/** A change is a read hint, not an assertion that a particular SIM exists. Call on the main looper. */
internal object SimSubscriptionChanges {
    fun observe(context: Context, changed: () -> Unit): Closeable? {
        if (Build.VERSION.SDK_INT < 22 || context.checkCallingOrSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return null
        return try { Api22.observe(context, changed) } catch (_: RuntimeException) { null }
    }

    @TargetApi(22)
    @Suppress("DEPRECATION")
    private object Api22 {
        fun observe(context: Context, changed: () -> Unit): Closeable {
            val manager = SubscriptionManager.from(context)
            val listener = object : SubscriptionManager.OnSubscriptionsChangedListener() {
                override fun onSubscriptionsChanged() { changed() }
            }
            try { manager.addOnSubscriptionsChangedListener(listener) }
            catch (error: RuntimeException) {
                try { manager.removeOnSubscriptionsChangedListener(listener) } catch (_: RuntimeException) { }
                throw error
            }
            return Closeable {
                try { manager.removeOnSubscriptionsChangedListener(listener) } catch (_: RuntimeException) { }
            }
        }
    }
}
