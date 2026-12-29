package com.cystack.locker.autofill.password.parser;

import com.cystack.locker.autofill.password.Field;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Identity of an autofill request, decided from system-provided data only.
 *
 * <p>Pure decision logic (no Android framework calls) so it can be unit tested on the JVM.
 *
 * <ul>
 *   <li>{@link #credentialKey}: storage key for the quick-fill credential. Full URI with scheme,
 *       e.g. {@code https://example.com} or {@code androidapp://com.example.app}. Web domains and
 *       package names therefore never share a key space.</li>
 *   <li>{@link #displayValue}: bare value handed to the JS side as the intent extra "url"
 *       (domain for trusted browsers, package name for apps). Used only to prefill search.</li>
 *   <li>{@link #isWeb}: true when the request was matched by a trusted browser's web domain;
 *       only web fields may be filled. False means matched by package; only native fields may
 *       be filled.</li>
 * </ul>
 */
public final class RequestIdentity {
    public static final String ANDROID_APP_SCHEME = "androidapp";
    public static final String DEFAULT_WEB_SCHEME = "https";

    public final String packageName;
    public final String credentialKey;
    public final String displayValue;
    public final boolean isWeb;

    RequestIdentity(String packageName, String credentialKey, String displayValue, boolean isWeb) {
        this.packageName = packageName;
        this.credentialKey = credentialKey;
        this.displayValue = displayValue;
        this.isWeb = isWeb;
    }

    /**
     * Decide the identity of a request.
     *
     * @param packageName      package of the requesting activity, from
     *                         {@code AssistStructure.getActivityComponent()}. Never from view content.
     * @param webDomain        first web domain found in the structure (may be null).
     * @param webScheme        scheme of the node carrying {@code webDomain} (may be null; API 28+).
     * @param isTrustedBrowser whether {@code packageName} is a verified, allowlisted browser.
     * @return the identity, or {@code null} if {@code packageName} is null/blank (no fill).
     */
    public static RequestIdentity decide(String packageName, String webDomain, String webScheme,
                                         boolean isTrustedBrowser) {
        if (isBlank(packageName)) {
            return null;
        }
        String pkg = packageName.trim();

        if (isTrustedBrowser && !isBlank(webDomain)) {
            String domain = webDomain.trim().toLowerCase(Locale.ROOT);
            String scheme = isBlank(webScheme)
                    ? DEFAULT_WEB_SCHEME
                    : webScheme.trim().toLowerCase(Locale.ROOT);
            return new RequestIdentity(pkg, scheme + "://" + domain, domain, true);
        }

        // Non-browser app (or browser without a web domain): the web domain is ignored entirely.
        return new RequestIdentity(pkg, ANDROID_APP_SCHEME + "://" + pkg, pkg, false);
    }

    /** Blacklist entries are package names: the requesting app is checked. */
    public boolean isBlacklisted(Set<String> blacklist) {
        return blacklist != null && blacklist.contains(packageName);
    }

    /**
     * Whether a node (and therefore its whole subtree) belongs to web content.
     *
     * @param parentInsideWeb whether the parent node is inside web content.
     * @param hasHtmlInfo     {@code node.getHtmlInfo() != null}.
     * @param webDomain       {@code node.getWebDomain()}.
     * @param className       {@code node.getClassName()}.
     */
    public static boolean computeInsideWeb(boolean parentInsideWeb, boolean hasHtmlInfo,
                                           String webDomain, CharSequence className) {
        return parentInsideWeb
                || hasHtmlInfo
                || !isBlank(webDomain)
                || (className != null && className.toString().contains("WebView"));
    }

    /** Accessor used by {@link #partition}. */
    public interface WebFlag<T> {
        boolean isWeb(T item);
    }

    /**
     * Keep only items on the side of the web/native partition matching the request:
     * web items for a web request, native items for an app request.
     * Returns a new list (never null; empty if {@code items} is null).
     */
    public static <T> List<T> partition(List<T> items, boolean webRequest, WebFlag<T> flag) {
        List<T> out = new ArrayList<>();
        if (items == null) {
            return out;
        }
        for (T item : items) {
            if (item != null && flag.isWeb(item) == webRequest) {
                out.add(item);
            }
        }
        return out;
    }

    /** {@link #partition} applied to {@link Field#isWebField}. */
    public static List<Field> filterFields(List<Field> fields, boolean webRequest) {
        return partition(fields, webRequest, f -> f.isWebField);
    }

    static boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }
}
