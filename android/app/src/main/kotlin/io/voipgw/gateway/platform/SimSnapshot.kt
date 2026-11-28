package io.voipgw.gateway.platform

import android.Manifest
import android.annotation.TargetApi
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SubscriptionInfo
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import io.voipgw.protocol.SimReadiness
import org.json.JSONArray
import org.json.JSONObject

/** Membership, slot state and send readiness share the same local observation rules. */
internal object SimSnapshot {
    data class Inventory(val sims: JSONArray, val authoritative: Boolean)
    private const val MAX_SLOTS = 8

    fun observe(context: Context): Inventory? {
        if (!canRead(context)) return null
        return try {
            val phone = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return null
            if (Build.VERSION.SDK_INT >= 22) Api22.observe(context, phone)
            else Inventory(JSONArray().put(item(0, null, card(phone.simState))), false)
        } catch (_: RuntimeException) { null }
    }

    fun readiness(context: Context, slot: Int, subId: Int?): SimReadiness.State {
        if (slot !in 0 until MAX_SLOTS || !canRead(context)) return SimReadiness.State.UNAVAILABLE
        if (Build.VERSION.SDK_INT >= 22 && (subId == null || subId < 0)) return SimReadiness.State.UNAVAILABLE
        if (Build.VERSION.SDK_INT < 22 && (slot != 0 || subId != null)) return SimReadiness.State.UNAVAILABLE
        return try {
            val phone = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return SimReadiness.State.UNKNOWN
            if (Build.VERSION.SDK_INT >= 22) Api22.readiness(context, phone, slot, checkNotNull(subId))
            else SimReadiness.decide(card(phone.simState), true)
        } catch (_: RuntimeException) { SimReadiness.State.UNKNOWN }
    }

    private fun canRead(context: Context) =
        context.checkCallingOrSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED

    private fun card(value: Int): SimReadiness.Card = when (value) {
        TelephonyManager.SIM_STATE_READY -> SimReadiness.Card.READY
        TelephonyManager.SIM_STATE_ABSENT -> SimReadiness.Card.ABSENT
        TelephonyManager.SIM_STATE_PIN_REQUIRED, TelephonyManager.SIM_STATE_PUK_REQUIRED,
        TelephonyManager.SIM_STATE_NETWORK_LOCKED -> SimReadiness.Card.LOCKED
        else -> SimReadiness.Card.OTHER
    }

    private fun item(slot: Int, subId: Int?, card: SimReadiness.Card) = JSONObject()
        .put("slot", slot).put("subId", subId ?: JSONObject.NULL)
        .put("state", when (card) {
            SimReadiness.Card.READY -> "ready"
            SimReadiness.Card.ABSENT -> "absent"
            SimReadiness.Card.LOCKED -> "locked"
            SimReadiness.Card.OTHER -> "unknown"
        })
        .put("carrier", JSONObject.NULL).put("reportedNumber", JSONObject.NULL)
        .put("mcc", JSONObject.NULL).put("mnc", JSONObject.NULL)

    // Keep API 22 types out of methods used by the API 19–21 path.
    @TargetApi(22)
    @Suppress("DEPRECATION")
    private object Api22 {
        private data class Sample(
            val ids: List<Pair<Int, Int>>,
            val cards: Map<Int, SimReadiness.Card>,
            val slotCount: Int?,
            val items: Map<Int, JSONObject>
        )
        private val mcc = Regex("[0-9]{3}")
        private val mnc = Regex("[0-9]{2,3}")
        private val phoneNumber = Regex("[+]?[0-9]{7,20}")

        fun observe(context: Context, phone: TelephonyManager): Inventory? {
            val sample = sample(context, phone, includeMetadata = true) ?: return null
            val active = sample.items.keys
            val full = sample.slotCount?.let { count ->
                (0 until count).all { slot ->
                    val state = sample.cards[slot]
                    if (slot in active) state == SimReadiness.Card.READY || state == SimReadiness.Card.LOCKED
                    else state == SimReadiness.Card.ABSENT
                }
            } ?: false
            val output = JSONArray()
            for (slot in sample.cards.keys.sorted()) {
                val entry = sample.items[slot]
                if (entry != null) output.put(entry)
                // An empty active list alone never proves absence. Only a complete,
                // stable observation may publish explicit inactive-slot absence.
                else if (full) output.put(item(slot, null, SimReadiness.Card.ABSENT))
            }
            return Inventory(output, full)
        }

        fun readiness(context: Context, phone: TelephonyManager, slot: Int, id: Int): SimReadiness.State {
            val sample = sample(context, phone, includeMetadata = false) ?: return SimReadiness.State.UNKNOWN
            if (sample.slotCount?.let { slot >= it } == true) return SimReadiness.State.UNAVAILABLE
            return SimReadiness.decide(sample.cards[slot] ?: SimReadiness.Card.OTHER,
                SimReadiness.subscriptionMatch(slot, id, sample.ids))
        }

        private fun sample(context: Context, phone: TelephonyManager, includeMetadata: Boolean): Sample? {
            val manager = SubscriptionManager.from(context)
            val count = modemSlots(phone)
            val first = entries(manager, count) ?: return null
            val ids = first.map(::identity)
            val cards = states(phone, ids, count)
            if (ids.any { cards[it.first] == SimReadiness.Card.ABSENT }) return null
            val items = if (includeMetadata) first.associate { sub ->
                val slot = sub.simSlotIndex
                slot to metadata(context, manager, sub, cards.getValue(slot))
            } else emptyMap()
            val second = entries(manager, count) ?: return null
            if (second.map(::identity) != ids || modemSlots(phone) != count) return null
            if (states(phone, ids, count) != cards) return null
            return Sample(ids, cards, count, items)
        }

        private fun modemSlots(phone: TelephonyManager): Int? {
            if (Build.VERSION.SDK_INT < 26) return null
            val count = if (Build.VERSION.SDK_INT >= 30) phone.activeModemCount else phone.phoneCount
            return count.takeIf { it in 1..MAX_SLOTS }
        }

        private fun identity(sub: SubscriptionInfo) = sub.simSlotIndex to sub.subscriptionId
        private fun entries(manager: SubscriptionManager, count: Int?): List<SubscriptionInfo>? {
            val list = manager.activeSubscriptionInfoList ?: return null
            if (list.size > MAX_SLOTS || list.any { it.simSlotIndex !in 0 until (count ?: MAX_SLOTS) || it.subscriptionId < 0 }) return null
            if (list.map { it.simSlotIndex }.toSet().size != list.size || list.map { it.subscriptionId }.toSet().size != list.size) return null
            return list.sortedBy { it.simSlotIndex }
        }

        private fun states(phone: TelephonyManager, ids: List<Pair<Int, Int>>, count: Int?): Map<Int, SimReadiness.Card> {
            val slots = count?.let { (0 until it).toList() } ?: ids.map { it.first }
            return slots.associateWith { slot ->
                val value = if (Build.VERSION.SDK_INT >= 26) phone.getSimState(slot)
                    else if (ids.size == 1 && slot == 0) phone.simState else TelephonyManager.SIM_STATE_UNKNOWN
                card(value)
            }
        }

        private fun metadata(context: Context, manager: SubscriptionManager, sub: SubscriptionInfo, state: SimReadiness.Card): JSONObject {
            val entry = item(sub.simSlotIndex, sub.subscriptionId, state)
            val name = sub.carrierName?.toString()?.trim()?.takeIf { it.isNotEmpty() && it.length <= 80 && it.none { c -> Character.isISOControl(c) } }
            if (name != null) entry.put("carrier", name)
            // Older integer APIs can lose leading zeroes, so do not guess MCC/MNC formatting.
            if (Build.VERSION.SDK_INT >= 29) {
                val country = sub.mccString?.takeIf(mcc::matches)
                val network = sub.mncString?.takeIf(mnc::matches)
                if (country != null && network != null) entry.put("mcc", country).put("mnc", network)
            }
            // Optional user-granted number access is never a prerequisite for SMS.
            if (Build.VERSION.SDK_INT >= 26 && context.checkCallingOrSelfPermission(Manifest.permission.READ_PHONE_NUMBERS) == PackageManager.PERMISSION_GRANTED) {
                val number = try {
                    val raw = if (Build.VERSION.SDK_INT >= 33) manager.getPhoneNumber(sub.subscriptionId) else sub.number
                    raw?.takeIf { it.length <= 64 }?.filterNot { it in " ()-" }?.takeIf(phoneNumber::matches)
                } catch (_: RuntimeException) { null }
                if (number != null) entry.put("reportedNumber", number)
            }
            return entry
        }
    }
}
