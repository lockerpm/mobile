package com.cystack.locker.autofill.password;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.util.Log;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Decides whether a requesting package is a browser whose reported web domain can be trusted.
 *
 * <p>Per the AutofillService "Web security" guidance, a WebView's web domain is only trusted when
 * the requesting app is a well-known browser on an allowlist ({@link PasswordUtils#CompatBrowsers}),
 * optionally with its signing certificate verified.
 */
public final class TrustedBrowsers {
    private static final String TAG = "TrustedBrowsers";

    /**
     * Browser package -> set of SHA-256 signing-certificate fingerprints (hex, case and ':'
     * separators are ignored).
     *
     * <p>TODO: pin the real signing-certificate SHA-256 fingerprints of the allowlisted browsers
     * (obtain them from the publishers / `apksigner verify --print-certs` on official APKs).
     * Intentionally left empty: no values have been verified yet. While a package has no pinned
     * fingerprints it is trusted by package name only. When adding a package here, also declare it
     * in the {@code <queries>} element of AndroidManifest.xml, otherwise PackageManager cannot see
     * it on Android 11+ and the check fails closed.
     */
    public static final Map<String, Set<String>> PINNED_CERT_SHA256 = Collections.emptyMap();

    private TrustedBrowsers() {
    }

    /** Allowlist + (if pinned) signing-certificate check using PackageManager. */
    public static boolean isTrustedBrowser(Context context, String packageName) {
        if (packageName == null || !PasswordUtils.CompatBrowsers.contains(packageName)) {
            return false;
        }
        Set<String> pinned = PINNED_CERT_SHA256.get(packageName);
        if (pinned == null || pinned.isEmpty()) {
            return true;
        }
        SignerFingerprints signers = readSignerFingerprints(context, packageName);
        if (signers == null) {
            return false;
        }
        return isTrusted(packageName, PasswordUtils.CompatBrowsers, PINNED_CERT_SHA256,
                signers.fingerprints, signers.requireAll);
    }

    /**
     * Pure decision.
     *
     * @param packageName        requesting package.
     * @param allowlist          allowed browser packages.
     * @param pinned             package -> pinned SHA-256 fingerprints.
     * @param actualFingerprints SHA-256 fingerprints of the installed package's signers
     *                           (only consulted if the package has pinned fingerprints).
     * @param requireAllSigners  true: every actual signer must be pinned (multiple signers);
     *                           false: any certificate in the signing lineage may match.
     * @return false if not allowlisted; true if allowlisted with nothing pinned; otherwise whether
     * the actual signers match the pinned set.
     */
    public static boolean isTrusted(String packageName, Set<String> allowlist,
                                    Map<String, Set<String>> pinned,
                                    List<String> actualFingerprints, boolean requireAllSigners) {
        if (packageName == null || allowlist == null || !allowlist.contains(packageName)) {
            return false;
        }
        Set<String> expected = pinned == null ? null : pinned.get(packageName);
        if (expected == null || expected.isEmpty()) {
            return true;
        }
        if (actualFingerprints == null || actualFingerprints.isEmpty()) {
            return false;
        }
        Set<String> normalizedExpected = new HashSet<>();
        for (String fp : expected) {
            String n = normalizeFingerprint(fp);
            if (n != null) {
                normalizedExpected.add(n);
            }
        }
        boolean anyMatch = false;
        for (String fp : actualFingerprints) {
            String n = normalizeFingerprint(fp);
            boolean match = n != null && normalizedExpected.contains(n);
            if (requireAllSigners && !match) {
                return false;
            }
            anyMatch |= match;
        }
        return anyMatch;
    }

    /** Lowercase hex without ':' separators or whitespace; null if blank. */
    public static String normalizeFingerprint(String fingerprint) {
        if (fingerprint == null) {
            return null;
        }
        String n = fingerprint.replace(":", "").replaceAll("\\s", "").toLowerCase(Locale.ROOT);
        return n.isEmpty() ? null : n;
    }

    static final class SignerFingerprints {
        final List<String> fingerprints;
        final boolean requireAll;

        SignerFingerprints(List<String> fingerprints, boolean requireAll) {
            this.fingerprints = fingerprints;
            this.requireAll = requireAll;
        }
    }

    @SuppressWarnings("deprecation")
    static SignerFingerprints readSignerFingerprints(Context context, String packageName) {
        PackageManager pm = context.getPackageManager();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES);
                SigningInfo signingInfo = info.signingInfo;
                if (signingInfo == null) {
                    return null;
                }
                if (signingInfo.hasMultipleSigners()) {
                    return new SignerFingerprints(sha256(signingInfo.getApkContentsSigners()), true);
                }
                return new SignerFingerprints(sha256(signingInfo.getSigningCertificateHistory()), false);
            }
            PackageInfo info = pm.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
            return new SignerFingerprints(sha256(info.signatures), true);
        } catch (PackageManager.NameNotFoundException e) {
            Log.w(TAG, "Package not visible or not installed: " + packageName);
            return null;
        } catch (NoSuchAlgorithmException e) {
            Log.e(TAG, "SHA-256 unavailable", e);
            return null;
        }
    }

    private static List<String> sha256(Signature[] signatures) throws NoSuchAlgorithmException {
        List<String> out = new ArrayList<>();
        if (signatures == null) {
            return out;
        }
        for (Signature signature : signatures) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(signature.toByteArray());
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format(Locale.ROOT, "%02x", b));
            }
            out.add(sb.toString());
        }
        return out;
    }
}
