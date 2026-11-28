package io.voipgw.gateway

import io.voipgw.gateway.platform.CallPrerequisiteProbe
import io.voipgw.gateway.platform.CallPrerequisiteProbe.DialerRole
import io.voipgw.gateway.platform.CapabilityProber.Observation
import org.junit.Assert.assertEquals
import org.junit.Test

class CallPrerequisiteProbeTest {
    private val now = 1000L

    @Test fun observedPrerequisitesNeverEnableCallCommands() {
        assertEquals(Observation("unsupported", now, "CALL_PROBE_UNAVAILABLE"), sample(
            sdk = 33, hasTelephony = ::unexpectedRead, voiceCapable = ::unexpectedRead,
        ))
        assertEquals(Observation("unsupported", now, "CALL_DIALER_ROLE_NOT_HELD"), sample(role = { DialerRole.NOT_HELD }))
        assertEquals(Observation("unsupported", now, "CALL_DIALER_ROLE_UNAVAILABLE"), sample(role = { DialerRole.UNAVAILABLE }))
    }

    @Test fun absentCallingFeatureOrVoiceSupportIsNotAnUnknownRead() {
        val missing = Observation("unsupported", now, "CALL_VOICE_PREREQUISITE_MISSING")
        assertEquals(missing, sample(hasCallingFeature = { false }, telecomVisible = ::unexpectedRead, role = ::unexpectedRead))
        assertEquals(missing, sample(sdk = 32, hasCallingFeature = ::unexpectedRead, voiceCapable = { false }))
        assertEquals(missing, sample(sdk = 19, hasTelephony = { false }, voiceCapable = ::unexpectedRead))
        assertEquals(Observation("untested", now, "CALL_VOICE_OBSERVATION_UNAVAILABLE"), sample(
            sdk = 22, hasCallingFeature = ::unexpectedRead, voiceCapable = { null }, role = ::unexpectedRead,
        ))
    }

    @Test fun legacyPlatformDoesNotReadApisItCannotObserve() {
        for (sdk in 19..20) {
            assertEquals(Observation("untested", now, "CALL_TELECOM_OBSERVATION_UNAVAILABLE"), sample(
                sdk = sdk, hasCallingFeature = ::unexpectedRead, voiceCapable = ::unexpectedRead,
                telecomVisible = ::unexpectedRead, role = ::unexpectedRead,
            ))
        }
        assertEquals(Observation("untested", now, "CALL_VOICE_OBSERVATION_UNAVAILABLE"), sample(
            sdk = 21, hasCallingFeature = ::unexpectedRead, voiceCapable = ::unexpectedRead, role = ::unexpectedRead,
        ))
        assertEquals(Observation("untested", now, "CALL_DIALER_ROLE_UNKNOWN"), sample(
            sdk = 28, hasCallingFeature = ::unexpectedRead, role = ::unexpectedRead,
        ))
        assertEquals(Observation("unsupported", now, "CALL_PROBE_UNAVAILABLE"), sample(sdk = 29))
    }

    @Test fun noVisibleTelecomDiffersFromAnUnavailableLookup() {
        assertEquals(Observation("unsupported", now, "CALL_TELECOM_NOT_VISIBLE"), sample(telecomVisible = { false }))
        assertEquals(Observation("untested", now, "CALL_TELECOM_OBSERVATION_UNAVAILABLE"), sample(
            telecomVisible = { throw SecurityException("synthetic sensitive detail") }, role = ::unexpectedRead,
        ))
        val unknownRole = Observation("untested", now, "CALL_DIALER_ROLE_UNKNOWN")
        assertEquals(unknownRole, sample(role = { null }))
        assertEquals(unknownRole, sample(role = { throw IllegalStateException("synthetic sensitive detail") }))
    }

    private fun sample(
        sdk: Int = 35,
        hasTelephony: () -> Boolean = { true },
        hasCallingFeature: () -> Boolean = { true },
        voiceCapable: () -> Boolean? = { true },
        telecomVisible: () -> Boolean = { true },
        role: () -> DialerRole? = { DialerRole.HELD },
    ) = CallPrerequisiteProbe.observe(sdk, now, hasTelephony, hasCallingFeature, voiceCapable, telecomVisible, role)

    private fun unexpectedRead(): Nothing = throw AssertionError("Read an inapplicable or unnecessary Android prerequisite")
}
