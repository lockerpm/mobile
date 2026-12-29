package com.cystack.locker.autofill.password.parser;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import com.cystack.locker.autofill.password.PasswordUtils;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;

public class RequestIdentityTest {

    // ---------------------------------------------------------------- decide

    @Test
    public void decide_trustedBrowserWithDomain_usesHttpsWebKey() {
        RequestIdentity id = RequestIdentity.decide("com.android.chrome", "example.com", null, true);
        assertNotNull(id);
        assertEquals("com.android.chrome", id.packageName);
        assertEquals("https://example.com", id.credentialKey);
        assertEquals("example.com", id.displayValue);
        assertTrue(id.isWeb);
    }

    @Test
    public void decide_trustedBrowser_explicitHttpSchemeKept() {
        RequestIdentity id = RequestIdentity.decide("com.android.chrome", "example.com", "http", true);
        assertEquals("http://example.com", id.credentialKey);
        assertEquals("example.com", id.displayValue);
        assertTrue(id.isWeb);
    }

    @Test
    public void decide_trustedBrowser_blankSchemeDefaultsToHttps() {
        assertEquals("https://example.com",
                RequestIdentity.decide("com.android.chrome", "example.com", "", true).credentialKey);
        assertEquals("https://example.com",
                RequestIdentity.decide("com.android.chrome", "example.com", "   ", true).credentialKey);
    }

    @Test
    public void decide_untrustedAppWithWebDomain_ignoresDomain() {
        RequestIdentity id = RequestIdentity.decide("com.evil.app", "victim.com", "https", false);
        assertNotNull(id);
        assertEquals("com.evil.app", id.packageName);
        assertEquals("androidapp://com.evil.app", id.credentialKey);
        assertEquals("com.evil.app", id.displayValue);
        assertFalse(id.isWeb);
        assertFalse(id.credentialKey.contains("victim.com"));
        assertFalse(id.displayValue.contains("victim.com"));
    }

    @Test
    public void decide_trustedBrowserWithoutDomain_fallsBackToAndroidApp() {
        RequestIdentity nullDomain = RequestIdentity.decide("com.android.chrome", null, null, true);
        assertEquals("androidapp://com.android.chrome", nullDomain.credentialKey);
        assertEquals("com.android.chrome", nullDomain.displayValue);
        assertFalse(nullDomain.isWeb);

        RequestIdentity blankDomain = RequestIdentity.decide("com.android.chrome", "  ", "https", true);
        assertEquals("androidapp://com.android.chrome", blankDomain.credentialKey);
        assertFalse(blankDomain.isWeb);
    }

    @Test
    public void decide_nullOrBlankPackage_returnsNull() {
        assertNull(RequestIdentity.decide(null, "example.com", "https", true));
        assertNull(RequestIdentity.decide("", "example.com", "https", true));
        assertNull(RequestIdentity.decide("   ", "example.com", "https", true));
        assertNull(RequestIdentity.decide(null, null, null, false));
    }

    @Test
    public void decide_normalisesDomainAndSchemeCaseAndWhitespace() {
        RequestIdentity id = RequestIdentity.decide("  com.android.chrome  ", "  Example.COM ", " HTTPS ", true);
        assertEquals("com.android.chrome", id.packageName);
        assertEquals("https://example.com", id.credentialKey);
        assertEquals("example.com", id.displayValue);
    }

    @Test
    public void decide_packageIsTrimmedButCasePreserved() {
        RequestIdentity id = RequestIdentity.decide("  com.Example.App ", null, null, false);
        assertEquals("com.Example.App", id.packageName);
        assertEquals("androidapp://com.Example.App", id.credentialKey);
        assertEquals("com.Example.App", id.displayValue);
    }

    /** Regression: a package literally named like a domain must not collide with the web key. */
    @Test
    public void decide_packageNamedLikeDomain_doesNotCollideWithWebKey() {
        RequestIdentity app = RequestIdentity.decide("example.com", "example.com", "https", false);
        RequestIdentity web = RequestIdentity.decide("com.android.chrome", "example.com", "https", true);
        assertEquals("androidapp://example.com", app.credentialKey);
        assertEquals("https://example.com", web.credentialKey);
        assertNotEquals(app.credentialKey, web.credentialKey);
        assertFalse(app.isWeb);
        assertTrue(web.isWeb);
    }

    // ---------------------------------------------------------------- isBlacklisted

    @Test
    public void isBlacklisted_withRealBlacklist() {
        assertTrue(RequestIdentity.decide("com.cystack.locker", null, null, false)
                .isBlacklisted(PasswordUtils.BlacklistedUris));
        assertTrue(RequestIdentity.decide("com.cystack.locker.staging", null, null, false)
                .isBlacklisted(PasswordUtils.BlacklistedUris));
        assertTrue(RequestIdentity.decide("com.android.settings", null, null, false)
                .isBlacklisted(PasswordUtils.BlacklistedUris));
        assertFalse(RequestIdentity.decide("com.example.app", null, null, false)
                .isBlacklisted(PasswordUtils.BlacklistedUris));
    }

    @Test
    public void isBlacklisted_checksPackageNotDomain() {
        // A trusted browser showing a page whose domain equals a blacklisted package is not blacklisted.
        RequestIdentity web = RequestIdentity.decide("com.android.chrome", "com.cystack.locker", null, true);
        assertFalse(web.isBlacklisted(PasswordUtils.BlacklistedUris));
    }

    @Test
    public void isBlacklisted_nullBlacklist_false() {
        assertFalse(RequestIdentity.decide("com.cystack.locker", null, null, false).isBlacklisted(null));
    }

    // ---------------------------------------------------------------- computeInsideWeb

    @Test
    public void computeInsideWeb_truthTable() {
        // nothing web-like
        assertFalse(RequestIdentity.computeInsideWeb(false, false, null, null));
        assertFalse(RequestIdentity.computeInsideWeb(false, false, "", "android.widget.EditText"));
        assertFalse(RequestIdentity.computeInsideWeb(false, false, "   ", "android.widget.LinearLayout"));
        // each signal alone
        assertTrue(RequestIdentity.computeInsideWeb(true, false, null, null));
        assertTrue(RequestIdentity.computeInsideWeb(false, true, null, null));
        assertTrue(RequestIdentity.computeInsideWeb(false, false, "example.com", null));
        assertTrue(RequestIdentity.computeInsideWeb(false, false, null, "android.webkit.WebView"));
        assertTrue(RequestIdentity.computeInsideWeb(false, false, null, "org.chromium.content.MyWebViewSubclass"));
        // parent inside web propagates even for native-looking class
        assertTrue(RequestIdentity.computeInsideWeb(true, false, null, "android.widget.EditText"));
        // all signals
        assertTrue(RequestIdentity.computeInsideWeb(true, true, "example.com", "android.webkit.WebView"));
    }

    // ---------------------------------------------------------------- partition

    private static final class Item {
        final String name;
        final boolean web;

        Item(String name, boolean web) {
            this.name = name;
            this.web = web;
        }
    }

    private static final RequestIdentity.WebFlag<Item> FLAG = i -> i.web;

    @Test
    public void partition_webRequestKeepsOnlyWebItems() {
        Item w1 = new Item("w1", true), n1 = new Item("n1", false), w2 = new Item("w2", true);
        List<Item> out = RequestIdentity.partition(Arrays.asList(w1, n1, w2), true, FLAG);
        assertEquals(Arrays.asList(w1, w2), out);
    }

    @Test
    public void partition_appRequestKeepsOnlyNativeItems() {
        Item w1 = new Item("w1", true), n1 = new Item("n1", false), n2 = new Item("n2", false);
        List<Item> out = RequestIdentity.partition(Arrays.asList(w1, n1, n2), false, FLAG);
        assertEquals(Arrays.asList(n1, n2), out);
    }

    @Test
    public void partition_nullListReturnsEmptyList() {
        List<Item> out = RequestIdentity.partition(null, true, FLAG);
        assertNotNull(out);
        assertTrue(out.isEmpty());
    }

    @Test
    public void partition_skipsNullItems() {
        Item n1 = new Item("n1", false);
        List<Item> out = RequestIdentity.partition(Arrays.asList(null, n1, null), false, FLAG);
        assertEquals(Collections.singletonList(n1), out);
    }

    @Test
    public void partition_returnsNewMutableList() {
        List<Item> in = new ArrayList<>(Arrays.asList(new Item("n1", false), new Item("n2", false)));
        List<Item> out = RequestIdentity.partition(in, false, FLAG);
        assertNotSame(in, out);
        assertEquals(in, out);
        out.clear();
        assertEquals(2, in.size());
    }

    @Test
    public void partition_emptyInput() {
        assertTrue(RequestIdentity.partition(new ArrayList<Item>(), false, FLAG).isEmpty());
    }

    @Test
    public void filterFields_nullReturnsEmpty() {
        assertTrue(RequestIdentity.filterFields(null, true).isEmpty());
    }

    @Test
    public void isBlank() {
        assertTrue(RequestIdentity.isBlank(null));
        assertTrue(RequestIdentity.isBlank(""));
        assertTrue(RequestIdentity.isBlank(" \t"));
        assertFalse(RequestIdentity.isBlank("a"));
        assertFalse(RequestIdentity.isBlank(" a "));
    }
}
