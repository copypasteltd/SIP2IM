package io.voipgw.gateway.ui

import io.voipgw.gateway.core.BindingFence
import io.voipgw.protocol.BindingAddress
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

/** Core emits host, port and code using URLSearchParams. A link carries only a draft. */
internal class BindingLink private constructor(val origin: String, val code: String) {
    companion object {
        private const val MAX_LINK_LENGTH = 1024
        // Keep only hosts supported by the existing HTTP binding-origin path.
        private val HOST = Regex("[A-Za-z0-9.-]{1,253}")
        private val PORT = Regex("[1-9][0-9]{0,4}")
        private val FIELDS = setOf("host", "port", "code")

        fun mayPrefill(state: BindingFence.State, busy: Boolean): Boolean =
            state == BindingFence.State.UNBOUND && !busy

        fun parse(value: String?): BindingLink? {
            if (value == null || value.length > MAX_LINK_LENGTH) return null
            return try {
                val uri = URI(value)
                if (uri.scheme != "voipgw" || uri.rawAuthority != "bind" ||
                    uri.rawPath != "" || uri.rawFragment != null
                ) return null

                val query = uri.rawQuery ?: return null
                val fields = mutableMapOf<String, String>()
                for (entry in query.split('&')) {
                    val parts = entry.split('=', limit = 2)
                    if (parts.size != 2 || parts[0] !in FIELDS || parts[0] in fields) return null
                    fields[parts[0]] = URLDecoder.decode(parts[1], "UTF-8")
                }
                val host = fields["host"] ?: return null
                val port = fields["port"] ?: return null
                val code = fields["code"] ?: return null
                if (!HOST.matches(host) || !PORT.matches(port) || port.toInt() > 65535 ||
                    !BindingAddress.code(code)
                ) return null

                BindingLink(BindingAddress.origin("http://$host:$port"), code)
            } catch (_: URISyntaxException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}
