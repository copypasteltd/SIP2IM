package io.voipgw.protocol

/** Bounded RFC 8259 decoding without platform JSON coercions or last-key-wins behavior. */
internal object DeviceCommandJson {
    private const val MAX_UNITS = 131_072
    private const val MAX_DEPTH = 64
    private const val MAX_VALUES = 16_384

    fun objectOrNull(text: String): Map<String, Any?>? {
        if (text.length > MAX_UNITS) return null
        return try { Reader(text).root() } catch (_: MalformedJson) { null }
    }

    /** Keep out-of-range and non-integer lexemes exact for malformed-command replay checks. */
    private data class NumberLexeme(val raw: String)

    fun encodeObject(value: Map<String, Any?>, sortKeys: Boolean, quote: (String) -> String): String =
        buildString { appendValue(value, sortKeys, quote) }

    private fun StringBuilder.appendValue(value: Any?, sortKeys: Boolean, quote: (String) -> String) {
        when (value) {
            null -> append("null")
            is String -> append(quote(value))
            is Boolean, is Int, is Long -> append(value.toString())
            is NumberLexeme -> append(value.raw)
            is List<*> -> {
                append('[')
                value.forEachIndexed { i, item ->
                    if (i != 0) append(',')
                    appendValue(item, sortKeys, quote)
                }
                append(']')
            }
            is Map<*, *> -> {
                append('{')
                val keys = value.keys.map { it as String }.let { if (sortKeys) it.sorted() else it }
                keys.forEachIndexed { i, key ->
                    if (i != 0) append(',')
                    append(quote(key)).append(':')
                    appendValue(value[key], sortKeys, quote)
                }
                append('}')
            }
            else -> error("Unexpected command JSON value")
        }
    }

    private class MalformedJson : RuntimeException()

    private class Reader(private val text: String) {
        private var at = 0
        private var values = 0

        fun root(): Map<String, Any?> {
            space(); expect('{')
            val result = objectBody(1)
            space()
            if (at != text.length) malformed()
            return result
        }

        private fun value(depth: Int): Any? {
            if (depth > MAX_DEPTH || ++values > MAX_VALUES) malformed()
            space()
            return when (peek() ?: malformed()) {
                '{' -> { at++; objectBody(depth) }
                '[' -> { at++; arrayBody(depth) }
                '"' -> string()
                't' -> { literal("true"); true }
                'f' -> { literal("false"); false }
                'n' -> { literal("null"); null }
                '-', in '0'..'9' -> number()
                else -> malformed()
            }
        }

        private fun objectBody(depth: Int): Map<String, Any?> {
            val result = linkedMapOf<String, Any?>()
            space()
            if (take('}')) return result
            do {
                space()
                val name = string()
                if (result.containsKey(name)) malformed()
                space(); expect(':')
                result[name] = value(depth + 1)
                space()
            } while (take(','))
            expect('}')
            return result
        }

        private fun arrayBody(depth: Int): List<Any?> {
            val result = mutableListOf<Any?>()
            space()
            if (take(']')) return result
            do {
                result.add(value(depth + 1))
                space()
            } while (take(','))
            expect(']')
            return result
        }

        private fun string(): String {
            expect('"')
            val result = StringBuilder()
            while (at < text.length) {
                val next = text[at++]
                if (next == '"') {
                    val decoded = result.toString()
                    var i = 0
                    while (i < decoded.length) {
                        val c = decoded[i++]
                        if (Character.isHighSurrogate(c)) {
                            if (i == decoded.length || !Character.isLowSurrogate(decoded[i++])) malformed()
                        } else if (Character.isLowSurrogate(c)) malformed()
                    }
                    return decoded
                }
                if (next < ' ') malformed()
                result.append(if (next == '\\') escape() else next)
            }
            malformed()
        }

        private fun escape(): Char {
            if (at >= text.length) malformed()
            return when (val ch = text[at++]) {
                '"', '\\', '/' -> ch
                'b' -> '\b'
                'f' -> '\u000c'
                'n' -> '\n'
                'r' -> '\r'
                't' -> '\t'
                'u' -> {
                    var code = 0
                    repeat(4) {
                        val digit = when (val c = peek() ?: malformed()) {
                            in '0'..'9' -> c - '0'
                            in 'A'..'F' -> c - 'A' + 10
                            in 'a'..'f' -> c - 'a' + 10
                            else -> malformed()
                        }
                        at++; code = (code shl 4) or digit
                    }
                    code.toChar()
                }
                else -> malformed()
            }
        }

        private fun number(): Any {
            val start = at
            take('-')
            if (!take('0')) digits()
            var plain = true
            if (take('.')) { plain = false; digits() }
            if (take('e') || take('E')) { plain = false; if (!take('+')) take('-'); digits() }
            if (at - start > 256) malformed()
            val raw = text.substring(start, at)
            // Keep lexical integer form distinct from fractions and exponent notation.
            if (plain) raw.toLongOrNull()?.let { return it }
            return NumberLexeme(raw)
        }

        private fun digits() {
            val start = at
            while (peek()?.let { it in '0'..'9' } == true) at++
            if (start == at) malformed()
        }
        private fun space() { while (peek() == ' ' || peek() == '\t' || peek() == '\r' || peek() == '\n') at++ }
        private fun peek(): Char? = text.getOrNull(at)
        private fun take(ch: Char): Boolean = if (peek() == ch) { at++; true } else false
        private fun expect(ch: Char) { if (!take(ch)) malformed() }
        private fun literal(word: String) { if (!text.startsWith(word, at)) malformed(); at += word.length }
        private fun malformed(): Nothing = throw MalformedJson()
    }
}
