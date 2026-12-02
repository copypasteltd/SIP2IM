package io.voipgw.gateway.ui

import android.content.Context
import android.content.res.Configuration
import io.voipgw.gateway.core.CommandLedger
import io.voipgw.gateway.core.Credentials
import java.util.Locale

internal enum class ActiveActivityLocale(val tag: String, val locale: Locale) {
    ENGLISH("en", Locale.ENGLISH),
    SIMPLIFIED_CHINESE("zh-CN", Locale.SIMPLIFIED_CHINESE),
    HONG_KONG_CHINESE("zh-HK", Locale("zh", "HK")),
    RUSSIAN("ru", Locale("ru"));

    companion object {
        fun fromTag(tag: String?): ActiveActivityLocale? = values().firstOrNull { it.tag == tag }

        fun readCurrent(currentBinding: () -> String?, readTag: (String) -> String?): ActiveActivityLocale? {
            return try {
                val bindingId = currentBinding() ?: return null
                val locale = fromTag(readTag(bindingId)) ?: return null
                // A binding may be retired while the separate config ledger is being read.
                locale.takeIf { currentBinding() == bindingId }
            } catch (_: RuntimeException) { null }
        }
    }
}

/** Main-thread gate: no relaunch before post-resume, after state save, or while the UI is busy. */
internal class ActivityLocaleRefresh {
    private var ready = false
    var requested: ActiveActivityLocale? = null
        private set

    fun postResume() { ready = true }
    fun block() { ready = false }

    fun request(
        uiIdle: Boolean,
        displayed: ActiveActivityLocale?,
        previousRequest: ActiveActivityLocale?,
        read: () -> ActiveActivityLocale?,
    ): Boolean {
        if (!ready || !uiIdle || requested != null) return false
        val desired = read() ?: return false
        // The replacement rereads the ledger; a failed attach read must not loop on this target.
        if (desired == displayed || desired == previousRequest) return false
        requested = desired
        return true
    }
}

/** Settings choice first, then the console-provided locale of the current binding; null keeps the system locale. */
internal fun resolveActivityLocale(context: Context): ActiveActivityLocale? {
    UiPreferences.language(context).locale?.let { return it }
    val credentials = lazy { Credentials(context) }
    return ActiveActivityLocale.readCurrent({ credentials.value.fence.startBindingId() }) { bindingId ->
        val ledger = CommandLedger(context)
        try { ledger.config(bindingId, "locale") } finally { ledger.close() }
    }
}

/** API 17+; only override locale/layout direction, not density or the system font scale. */
internal fun localizedContext(base: Context, locale: ActiveActivityLocale?): Context =
    if (locale == null) base else base.createConfigurationContext(Configuration().apply {
        fontScale = 0f
        setLocale(locale.locale)
    })
