package io.voipgw.gateway.core

import io.voipgw.gateway.core.ConnectionObservation.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayConnectionObservationTest {
    private fun connection(generation: String) =
        BindingConnection(BoundIdentity("binding", "device", "test-token", "http://example.test"), generation)

    @Test fun transportOpenIsNotAnAcceptedHelloAndDisconnectDropsConnectedState() {
        val observation = ConnectionObservation()
        val service = observation.beginInstance()
        val active = connection("one")
        assertTrue(observation.beginConnection(service, active))
        assertEquals(State.CONNECTING, observation.current())
        assertFalse(observation.helloAccepted(service, active))
        assertTrue(observation.awaitingHello(service, active))
        assertEquals(State.AWAITING_HELLO, observation.current())
        assertTrue(observation.helloAccepted(service, active))
        assertEquals(State.CONNECTED, observation.current())
        assertFalse(observation.awaitingHello(service, active))
        active.observeDisconnect()
        assertEquals(State.DISCONNECTING, observation.current())
        assertTrue(observation.observeDisconnect(service, active))
        assertFalse(observation.observeDisconnect(service, active))
        assertTrue(observation.finishConnection(service, active, released = true))
        assertEquals(State.RECONNECTING, observation.current())
    }

    @Test fun onlyTheExactGenerationCanChangeTheCurrentServiceProjection() {
        val observation = ConnectionObservation()
        val service = observation.beginInstance()
        val old = connection("old")
        val current = connection("current")
        assertTrue(observation.beginConnection(service, old))
        old.observeDisconnect()
        assertTrue(observation.finishConnection(service, old, released = true))
        assertTrue(observation.beginConnection(service, current))
        assertTrue(observation.awaitingHello(service, current))
        assertFalse(observation.helloAccepted(service, old))
        assertFalse(observation.observeDisconnect(service, old))
        assertFalse(observation.finishConnection(service, old, released = false))
        assertEquals(State.AWAITING_HELLO, observation.current())
        assertTrue(observation.helloAccepted(service, current))
    }

    @Test fun retryObservationDoesNotBelongToAReplacementBinding() {
        val observation = ConnectionObservation()
        val service = observation.beginInstance()
        val original = BindingConnection(BoundIdentity("binding", "device", "test-token", "http://example.test"), "original")
        val replacement = BindingConnection(BoundIdentity("replacement", "device-new", "test-token", "http://example.test"), "other")
        assertTrue(observation.beginConnection(service, original))
        assertEquals(State.UNKNOWN, observation.currentFor(replacement.identity.id))
        original.observeDisconnect()
        assertTrue(observation.finishConnection(service, original, released = true))
        assertEquals(State.RECONNECTING, observation.currentFor(original.identity.id))
        assertEquals(State.UNKNOWN, observation.currentFor(replacement.identity.id))
        assertFalse(observation.beginConnection(service, replacement))
        val fresh = observation.beginInstance()
        assertTrue(observation.beginConnection(fresh, replacement))
        assertEquals(State.UNKNOWN, observation.currentFor(original.identity.id))
        assertEquals(State.CONNECTING, observation.currentFor(replacement.identity.id))
    }

    @Test fun replacedInstanceCannotPublishOrClearTheCurrentInstance() {
        val observation = ConnectionObservation()
        val oldService = observation.beginInstance()
        val old = connection("old")
        assertTrue(observation.beginConnection(oldService, old))
        val currentService = observation.beginInstance()
        val current = connection("current")
        assertFalse(observation.beginConnection(oldService, current))
        assertTrue(observation.beginConnection(currentService, current))
        old.observeDisconnect("ws:4003")
        assertFalse(observation.finishConnection(oldService, old, released = true))
        assertFalse(observation.endInstance(oldService))
        assertEquals(State.CONNECTING, observation.current())
        assertTrue(observation.endInstance(currentService))
        assertFalse(observation.awaitingHello(currentService, current))
        assertEquals(State.UNKNOWN, observation.current())
    }

    @Test fun reconciliationAndTerminalClosureDoNotPretendToReconnect() {
        val observation = ConnectionObservation()
        val service = observation.beginInstance()
        val uncertain = connection("one")
        assertTrue(observation.beginConnection(service, uncertain))
        assertTrue(observation.awaitingHello(service, uncertain))
        uncertain.observeDisconnect()
        assertFalse(observation.helloAccepted(service, uncertain))
        assertTrue(observation.finishConnection(service, uncertain, released = false))
        assertEquals(State.RECONCILIATION, observation.current())
        assertFalse(observation.beginConnection(service, connection("two")))

        val replacement = observation.beginInstance()
        val revoked = connection("three")
        assertTrue(observation.beginConnection(replacement, revoked))
        revoked.observeDisconnect()
        assertTrue(observation.observeDisconnect(replacement, revoked))
        revoked.observeDisconnect("ws:4003")
        assertTrue(observation.observeDisconnect(replacement, revoked))
        assertEquals(State.TERMINAL_CLOSED, observation.current())
        assertTrue(observation.finishConnection(replacement, revoked, released = false))
        assertEquals(State.TERMINAL_CLOSED, observation.current())
        assertFalse(observation.beginConnection(replacement, connection("four")))
    }

    @Test fun observersReadTheLatestStateAndCanUnregister() {
        val observation = ConnectionObservation()
        val seen = mutableListOf<State>()
        val observer = { seen.add(observation.current()); Unit }
        observation.register(observer)
        val service = observation.beginInstance()
        val active = connection("one")
        if (observation.beginConnection(service, active)) observation.notifyObservers()
        if (observation.awaitingHello(service, active)) observation.notifyObservers()
        observation.unregister(observer)
        if (observation.endInstance(service)) observation.notifyObservers()
        assertEquals(listOf(State.UNKNOWN, State.CONNECTING, State.AWAITING_HELLO), seen)
    }
}
