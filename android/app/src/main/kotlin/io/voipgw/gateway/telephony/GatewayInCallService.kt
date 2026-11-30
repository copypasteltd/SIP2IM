package io.voipgw.gateway.telephony

import android.annotation.TargetApi
import android.telecom.Call
import android.telecom.InCallService

/** Telecom companion InCallService: receives Call objects without replacing the default phone app. */
@TargetApi(33)
class GatewayInCallService : InCallService() {
    override fun onCreate() { super.onCreate(); GatewayCalls.bound(this) }
    override fun onDestroy() { GatewayCalls.bound(null); super.onDestroy() }
    override fun onCallAdded(call: Call) { GatewayCalls.callAdded(call) }
    override fun onCallRemoved(call: Call) { GatewayCalls.callRemoved(call) }
}
