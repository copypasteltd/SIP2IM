package io.voipgw.gateway.core

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Best effort: Android may restrict background foreground-service starts. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        try {
            val bindingId = Credentials(context).fence.startBindingId() ?: return
            GatewayStart.requestAtBoot(context, bindingId)
        } catch (_: RuntimeException) {
            // The original binding or local storage may be unreadable. Never fall back to an unscoped request.
        }
    }
}
