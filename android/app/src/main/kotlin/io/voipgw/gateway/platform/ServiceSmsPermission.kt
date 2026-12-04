package io.voipgw.gateway.platform

/** Current prerequisites only: no SMS content, delivery claim, history or repair authority. */
internal object ServiceSmsPermission {
    const val VERIFIED_MIUI_OP = 10018
    const val BLOCKED = "SMS_SERVICE_SMS_BLOCKED"
    const val UNOBSERVED = "SMS_SERVICE_SMS_UNOBSERVED"
    enum class State { ALLOWED, BLOCKED, UNOBSERVED }
    enum class Repair { UNOBSERVED, NOT_NEEDED, REPAIRED, BLOCKED }
    data class Readback(val state: State = State.UNOBSERVED, val repair: Repair = Repair.UNOBSERVED)

    fun verifiedOp(miui: Boolean, reflected: Int?): Int? =
        VERIFIED_MIUI_OP.takeIf { miui && reflected == VERIFIED_MIUI_OP }

    // AppOps MODE_DEFAULT / MODE_FOREGROUND are not an observed background allow.
    fun state(mode: Int?): State = when (mode) {
        0 -> State.ALLOWED
        1, 2 -> State.BLOCKED
        else -> State.UNOBSERVED
    }

    /** Parse only this operation. UID queries can include unrelated blocked operations. */
    fun shellMode(text: String?, uidScope: Boolean = false, op: Int = VERIFIED_MIUI_OP): State {
        if (text == null || text.length > 65_536) return State.UNOBSERVED
        val label = "(?:MIUIOP\\($op\\)|OP_READ_NOTIFICATION_SMS|READ_NOTIFICATION_SMS|$op)"
        val matches = Regex("(?m)^\\s*(Uid mode:\\s*)?$label:\\s*(allow|ignore|deny|errored|default|foreground)(?=;|\\s|$)")
            .findAll(text).toList()
        // A package query may contain both scopes; a --uid query may omit the prefix.
        val prefixed = matches.filter { it.groupValues[1].isNotEmpty() }
        val rows = (if (uidScope && prefixed.isNotEmpty()) prefixed else matches.filter { it.groupValues[1].isEmpty() })
            .map { it.groupValues[2] }
        if (rows.size != 1) return State.UNOBSERVED
        return when (rows.single()) {
            "allow" -> State.ALLOWED
            "ignore", "deny", "errored" -> State.BLOCKED
            else -> State.UNOBSERVED
        }
    }

    data class RepairTarget(val pkg: String, val uid: Int)
    fun repairTarget(pkg: String, uid: Int, caller: Int, verifiedPackage: Boolean): RepairTarget? =
        RepairTarget(pkg, uid).takeIf { verifiedPackage && uid >= 10_000 && uid == caller }

    /** Read-before-write and effective read-after-write; a command ACK is never permission evidence. */
    fun repair(verifiedOp: Int?, readEffective: () -> State, readPackage: () -> State,
               readUid: () -> State, allowPackage: () -> Boolean, allowUid: () -> Boolean): Readback {
        if (verifiedOp != VERIFIED_MIUI_OP) return Readback()
        val before = readEffective()
        if (before == State.ALLOWED) return Readback(before, Repair.NOT_NEEDED)
        val packageMode = readPackage()
        val uidMode = readUid()
        if (before != State.BLOCKED || (packageMode != State.BLOCKED && uidMode != State.BLOCKED)) return Readback(before)
        var accepted = true
        if (packageMode == State.BLOCKED) accepted = allowPackage() && accepted
        if (uidMode == State.BLOCKED) accepted = allowUid() && accepted
        val after = readEffective()
        return Readback(after, when {
            accepted && after == State.ALLOWED -> Repair.REPAIRED
            after == State.BLOCKED -> Repair.BLOCKED
            else -> Repair.UNOBSERVED
        })
    }

    fun observation(readback: Readback, now: Long): CapabilityProber.Observation = when (readback.state) {
        State.ALLOWED -> CapabilityProber.Observation("ok", now, null)
        State.BLOCKED -> CapabilityProber.Observation("fail", now, BLOCKED)
        State.UNOBSERVED -> CapabilityProber.Observation("untested", now, UNOBSERVED)
    }
}
