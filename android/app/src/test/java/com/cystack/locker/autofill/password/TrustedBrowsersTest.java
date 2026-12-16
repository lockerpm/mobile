package com.cystack.locker.autofill.password;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class TrustedBrowsersTest {
    private static final String BROWSER = "com.android.chrome";
    private static final String FP_A = "AA:BB:CC:DD:EE:FF:00:11";
    private static final String FP_A_PLAIN = "aabbccddeeff0011";
    private static final String FP_B = "0102030405060708";
    private static final String FP_EVIL = "deadbeefdeadbeef";

    private static final Set<String> ALLOW = new HashSet<>(Collections.singletonList(BROWSER));

    private static Map<String, Set<String>> pins(String pkg, String... fps) {
        Map<String, Set<String>> m = new HashMap<>();
        m.put(pkg, new HashSet<>(Arrays.asList(fps)));
        return m;
    }

    private static List<String> fps(String... v) {
        return Arrays.asList(v);
    }

    @Test
    public void notAllowlisted_false() {
        assertFalse(TrustedBrowsers.isTrusted("com.evil.app", ALLOW, Collections.emptyMap(), null, false));
        assertFalse(TrustedBrowsers.isTrusted("com.evil.app", ALLOW, pins("com.evil.app", FP_A), fps(FP_A), false));
        assertFalse(TrustedBrowsers.isTrusted(null, ALLOW, Collections.emptyMap(), null, false));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, null, Collections.emptyMap(), null, false));
    }

    @Test
    public void allowlistedNoPins_true() {
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, Collections.emptyMap(), null, false));
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, null, null, true));
        // empty pin set for the package counts as "no pins"
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER), null, true));
        // pins only for some other package
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins("org.mozilla.firefox", FP_A), null, true));
    }

    @Test
    public void realAllowlist_withRealPinsMap() {
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, PasswordUtils.CompatBrowsers,
                TrustedBrowsers.PINNED_CERT_SHA256, null, false));
        assertFalse(TrustedBrowsers.isTrusted("com.evil.app", PasswordUtils.CompatBrowsers,
                TrustedBrowsers.PINNED_CERT_SHA256, null, false));
    }

    @Test
    public void pinned_matchingFingerprint_true() {
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(FP_A_PLAIN), false));
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(FP_A_PLAIN), true));
        // pinned in plain form, actual reported with separators/upper case
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A_PLAIN), fps(FP_A), true));
    }

    @Test
    public void pinned_nonMatchingFingerprint_false() {
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(FP_EVIL), false));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(FP_EVIL), true));
    }

    @Test
    public void pinned_emptyOrNullActualFingerprints_false() {
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), null, false));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(), false));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps(), true));
        // blank / null entries never match
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), fps("", "  "), false));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, pins(BROWSER, FP_A), Arrays.asList((String) null), false));
    }

    @Test
    public void requireAllSigners_mixedSigners() {
        Map<String, Set<String>> p = pins(BROWSER, FP_A);
        // one pinned + one unknown signer
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_A, FP_EVIL), true));
        assertFalse(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_EVIL, FP_A), true));
        // lineage mode: any match suffices
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_EVIL, FP_A), false));
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_A, FP_EVIL), false));
    }

    @Test
    public void requireAllSigners_allPinned_true() {
        Map<String, Set<String>> p = pins(BROWSER, FP_A, FP_B);
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_A, FP_B), true));
        assertTrue(TrustedBrowsers.isTrusted(BROWSER, ALLOW, p, fps(FP_B), true));
    }

    @Test
    public void normalizeFingerprint() {
        assertEquals("aabbccddeeff0011", TrustedBrowsers.normalizeFingerprint("AA:BB:CC:DD:EE:FF:00:11"));
        assertEquals("aabbcc", TrustedBrowsers.normalizeFingerprint(" aa bb\tcc\n"));
        assertEquals("aabbcc", TrustedBrowsers.normalizeFingerprint("AA: BB :CC"));
        assertEquals("abcdef", TrustedBrowsers.normalizeFingerprint("ABCDEF"));
        assertNull(TrustedBrowsers.normalizeFingerprint(null));
        assertNull(TrustedBrowsers.normalizeFingerprint(""));
        assertNull(TrustedBrowsers.normalizeFingerprint("   "));
        assertNull(TrustedBrowsers.normalizeFingerprint(":::"));
        assertNull(TrustedBrowsers.normalizeFingerprint(" : : "));
    }
}
