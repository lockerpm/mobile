package com.cystack.locker.autofill.password.parser;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import android.app.assist.AssistStructure;
import android.app.assist.AssistStructure.ViewNode;
import android.app.assist.AssistStructure.WindowNode;
import android.content.ComponentName;
import android.content.Context;
import android.service.autofill.FillContext;
import android.service.autofill.FillRequest;
import android.service.autofill.SaveRequest;
import android.text.InputType;
import android.view.ViewStructure.HtmlInfo;
import android.view.autofill.AutofillId;

import com.cystack.locker.autofill.password.Field;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * End-to-end Parser tests on Mockito-mocked AssistStructure trees.
 * Build.VERSION.SDK_INT is 0 on the JVM, so the web scheme is never read (defaults to https)
 * and Field.idHint is never read.
 */
public class ParserTest {

    private static final int TEXT_PASSWORD = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD;
    private static final int TEXT_WEB_PASSWORD = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD;

    private final Context context = mock(Context.class);

    // ------------------------------------------------------------------ tree builder

    /** Fluent builder for a mocked ViewNode. */
    private static final class Node {
        final ViewNode view = mock(ViewNode.class);
        final AutofillId id = mock(AutofillId.class);
        final String label;

        Node(String label, String className) {
            this.label = label;
            when(view.getAutofillId()).thenReturn(id);
            when(view.getClassName()).thenReturn(className);
        }

        Node idEntry(String v) { when(view.getIdEntry()).thenReturn(v); return this; }
        Node idPackage(String v) { when(view.getIdPackage()).thenReturn(v); return this; }
        Node inputType(int v) { when(view.getInputType()).thenReturn(v); return this; }
        Node hints(String... v) { when(view.getAutofillHints()).thenReturn(v); return this; }
        Node webDomain(String v) { when(view.getWebDomain()).thenReturn(v); return this; }

        Node html(String tag) {
            HtmlInfo info = mock(HtmlInfo.class);
            when(info.getTag()).thenReturn(tag);
            when(view.getHtmlInfo()).thenReturn(info);
            return this;
        }

        Node children(Node... kids) {
            when(view.getChildCount()).thenReturn(kids.length);
            for (int i = 0; i < kids.length; i++) {
                when(view.getChildAt(i)).thenReturn(kids[i].view);
            }
            return this;
        }
    }

    private static Node layout(String label) {
        return new Node(label, "android.widget.LinearLayout");
    }

    private static Node webView(String label, String domain) {
        return new Node(label, "android.webkit.WebView").webDomain(domain);
    }

    private static Node webInput(String label) {
        return new Node(label, "android.view.View").html("input");
    }

    private static Node editText(String label) {
        return new Node(label, "android.widget.EditText");
    }

    private static AssistStructure structure(String activityPackage, String windowTitle, Node... roots) {
        AssistStructure s = mock(AssistStructure.class);
        if (activityPackage != null) {
            ComponentName cn = mock(ComponentName.class);
            when(cn.getPackageName()).thenReturn(activityPackage);
            when(cn.getClassName()).thenReturn(activityPackage + ".MainActivity");
            when(s.getActivityComponent()).thenReturn(cn);
        } else {
            when(s.getActivityComponent()).thenReturn(null);
        }
        when(s.getWindowNodeCount()).thenReturn(roots.length);
        for (int i = 0; i < roots.length; i++) {
            WindowNode w = mock(WindowNode.class);
            when(w.getRootViewNode()).thenReturn(roots[i].view);
            when(w.getTitle()).thenReturn(windowTitle);
            when(s.getWindowNodeAt(i)).thenReturn(w);
        }
        return s;
    }

    private static FillRequest fillRequest(AssistStructure... structures) {
        List<FillContext> contexts = new ArrayList<>();
        for (AssistStructure s : structures) {
            FillContext fc = mock(FillContext.class);
            when(fc.getStructure()).thenReturn(s);
            contexts.add(fc);
        }
        FillRequest req = mock(FillRequest.class);
        when(req.getFillContexts()).thenReturn(contexts);
        return req;
    }

    private static SaveRequest saveRequest(AssistStructure s) {
        FillContext fc = mock(FillContext.class);
        when(fc.getStructure()).thenReturn(s);
        SaveRequest req = mock(SaveRequest.class);
        when(req.getFillContexts()).thenReturn(new ArrayList<>(Arrays.asList(fc)));
        return req;
    }

    private static Set<AutofillId> ids(List<Field> fields) {
        Set<AutofillId> out = new HashSet<>();
        if (fields != null) {
            for (Field f : fields) out.add(f.autofillId);
        }
        return out;
    }

    private static Set<AutofillId> ids(Node... nodes) {
        Set<AutofillId> out = new HashSet<>();
        for (Node n : nodes) out.add(n.id);
        return out;
    }

    private static Field byId(List<Field> fields, Node node) {
        for (Field f : fields) if (f.autofillId == node.id) return f;
        return null;
    }

    /** Mixed tree: WebView(domain) with web username + password, plus native username + password. */
    private static final class MixedTree {
        final Node webUser = webInput("webUser").idEntry("username");
        final Node webPass = webInput("webPass").inputType(TEXT_WEB_PASSWORD);
        final Node web = webView("webview", "victim.com").children(webUser, webPass);
        final Node nativeUser = editText("nativeUser").idEntry("username");
        final Node nativePass = editText("nativePass").inputType(TEXT_PASSWORD);
        final Node root = layout("root").children(web, nativeUser, nativePass);
    }

    // ------------------------------------------------------------------ scenarios

    /** a. Malicious app hosting a WebView on victim.com next to its own native fields. */
    @Test
    public void attack_nonBrowserWithWebViewAndNativeFields_usesPackageAndFillsOnlyNative() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(fillRequest(structure("com.evil.app", null, t.root))).Parse(context);

        assertEquals("androidapp://com.evil.app", r.getCredentialKey());
        assertEquals("com.evil.app", r.getDisplayValue());
        assertEquals("com.evil.app", r.getPackageName());
        assertNotNull(r.getIdentity());
        assertFalse(r.getIdentity().isWeb);
        assertNotEquals("https://victim.com", r.getCredentialKey());
        assertFalse(r.getCredentialKey().contains("victim.com"));
        assertFalse(r.getDisplayValue().contains("victim.com"));
        assertFalse(r.isBlacklisted());

        List<Field> fillable = r.getFillable();
        assertNotNull(fillable);
        assertTrue("service casts fillable to ArrayList", fillable instanceof ArrayList);
        assertEquals(ids(t.nativeUser, t.nativePass), ids(fillable));
        for (Field f : fillable) {
            assertFalse("no web field may be filled for an app request", f.isWebField);
        }
        assertEquals(Field.FILL_TYPE_USERNAME, byId(fillable, t.nativeUser).fillType);
        assertEquals(Field.FILL_TYPE_PASSWORD, byId(fillable, t.nativePass).fillType);
    }

    /** b. Trusted browser with the same mixed tree: web key, only web fields filled. */
    @Test
    public void trustedBrowser_mixedTree_usesWebKeyAndFillsOnlyWeb() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(fillRequest(structure("com.android.chrome", null, t.root))).Parse(context);

        assertEquals("https://victim.com", r.getCredentialKey());
        assertEquals("victim.com", r.getDisplayValue());
        assertEquals("com.android.chrome", r.getPackageName());
        assertTrue(r.getIdentity().isWeb);
        assertFalse(r.isBlacklisted());

        List<Field> fillable = r.getFillable();
        assertNotNull(fillable);
        assertEquals(ids(t.webUser, t.webPass), ids(fillable));
        for (Field f : fillable) {
            assertTrue("only web fields may be filled for a web request", f.isWebField);
        }
        assertEquals(Field.FILL_TYPE_USERNAME, byId(fillable, t.webUser).fillType);
        assertEquals(Field.FILL_TYPE_PASSWORD, byId(fillable, t.webPass).fillType);
    }

    /** c. Plain native login, no WebView. */
    @Test
    public void nativeApp_noWebView_usesAndroidAppKeyAndFillsNative() {
        Node user = editText("user").idEntry("username");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root = layout("root").children(user, pass);

        Parser.Result r = new Parser(fillRequest(structure("com.example.bank", null, root))).Parse(context);

        assertEquals("androidapp://com.example.bank", r.getCredentialKey());
        assertEquals("com.example.bank", r.getDisplayValue());
        assertFalse(r.getIdentity().isWeb);
        assertEquals(ids(user, pass), ids(r.getFillable()));
        for (Field f : r.getFillable()) assertFalse(f.isWebField);
    }

    /** d. Non-browser app whose only login form is inside a WebView: nothing is filled. */
    @Test
    public void nonBrowser_onlyWebViewLogin_nothingFillable() {
        Node webUser = webInput("webUser").idEntry("username");
        Node webPass = webInput("webPass").inputType(TEXT_WEB_PASSWORD);
        Node web = webView("webview", "victim.com").children(webUser, webPass);
        Node root = layout("root").children(web);

        Parser.Result r = new Parser(fillRequest(structure("com.some.app", null, root))).Parse(context);

        assertEquals("androidapp://com.some.app", r.getCredentialKey());
        List<Field> fillable = r.getFillable();
        assertTrue("expected no fillable fields, got " + fillable, fillable == null || fillable.isEmpty());
    }

    /** e. Window title and view idPackage spoof a victim app: identity still from activity component. */
    @Test
    public void windowTitleAndIdPackageSpoofing_identityFromActivityComponent() {
        Node user = editText("user").idEntry("username").idPackage("com.victim.bank");
        Node pass = editText("pass").inputType(TEXT_PASSWORD).idPackage("com.victim.bank");
        Node root = layout("root").idPackage("com.victim.bank").children(user, pass);

        Parser.Result r = new Parser(fillRequest(
                structure("com.evil.app", "com.victim.bank/MainActivity", root))).Parse(context);

        assertEquals("com.evil.app", r.getPackageName());
        assertEquals("com.evil.app", r.getIdentity().packageName);
        assertEquals("androidapp://com.evil.app", r.getCredentialKey());
        assertEquals("com.evil.app", r.getDisplayValue());
        assertFalse(r.getCredentialKey().contains("victim"));
    }

    /** e'. A non-browser claiming a web domain on a native node gains nothing. */
    @Test
    public void nonBrowser_webDomainOnNativeNode_ignoredAndNodeTreatedAsWeb() {
        Node user = editText("user").idEntry("username").webDomain("victim.com");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root = layout("root").children(user, pass);

        Parser.Result r = new Parser(fillRequest(structure("com.evil.app", null, root))).Parse(context);

        assertEquals("androidapp://com.evil.app", r.getCredentialKey());
        // the node carrying a web domain is classified as web and excluded from the app partition
        assertEquals(ids(pass), ids(r.getFillable()));
    }

    /** f. No activity component: no identity, nothing fillable, treated as blacklisted. */
    @Test
    public void nullActivityComponent_noIdentityNoFill() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(fillRequest(structure(null, null, t.root))).Parse(context);

        assertNull(r.getIdentity());
        assertNull(r.getCredentialKey());
        assertNull(r.getDisplayValue());
        assertNull(r.getPackageName());
        assertTrue(r.isBlacklisted());
        List<Field> fillable = r.getFillable();
        assertTrue(fillable == null || fillable.isEmpty());
    }

    @Test
    public void blankActivityPackage_noIdentityNoFill() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(fillRequest(structure("  ", null, t.root))).Parse(context);
        assertNull(r.getIdentity());
        assertNull(r.getCredentialKey());
        assertTrue(r.isBlacklisted());
        assertTrue(r.getFillable() == null || r.getFillable().isEmpty());
    }

    @Test
    public void ownApp_isBlacklisted() {
        Node user = editText("user").idEntry("username");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root = layout("root").children(user, pass);

        Parser.Result r = new Parser(fillRequest(structure("com.cystack.locker", null, root))).Parse(context);
        assertEquals("androidapp://com.cystack.locker", r.getCredentialKey());
        assertTrue(r.isBlacklisted());
    }

    /** Trusted browser with no web domain anywhere (e.g. browser's own settings UI). */
    @Test
    public void trustedBrowser_noWebDomain_fallsBackToAppAndFillsNative() {
        Node user = editText("user").idEntry("username");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root = layout("root").children(user, pass);

        Parser.Result r = new Parser(fillRequest(structure("com.android.chrome", null, root))).Parse(context);
        assertEquals("androidapp://com.android.chrome", r.getCredentialKey());
        assertFalse(r.getIdentity().isWeb);
        assertEquals(ids(user, pass), ids(r.getFillable()));
    }

    /** Web domain on a deeper node; first domain in DFS order wins; subtree inherits web flag. */
    @Test
    public void trustedBrowser_nestedWebContent_descendantsAreWeb() {
        Node webPass = new Node("webPass", "android.widget.EditText").inputType(TEXT_WEB_PASSWORD);
        Node webUser = new Node("webUser", "android.widget.EditText").idEntry("username");
        Node container = new Node("container", "android.view.ViewGroup").children(webUser, webPass);
        Node web = new Node("web", "android.view.View").webDomain("Login.Example.com").children(container);
        Node urlBar = editText("urlBar").inputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        Node root = layout("root").children(urlBar, web);

        Parser.Result r = new Parser(fillRequest(structure("org.mozilla.firefox", null, root))).Parse(context);
        assertEquals("https://login.example.com", r.getCredentialKey());
        assertEquals("login.example.com", r.getDisplayValue());
        assertEquals(ids(webUser, webPass), ids(r.getFillable()));
        for (Field f : r.getFillable()) assertTrue(f.isWebField);
    }

    /** Multiple fill contexts: only the latest structure is parsed. */
    @Test
    public void multipleFillContexts_latestStructureUsed() {
        MixedTree old = new MixedTree();
        Node user = editText("user").idEntry("username");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root = layout("root").children(user, pass);

        Parser.Result r = new Parser(fillRequest(
                structure("com.android.chrome", null, old.root),
                structure("com.example.app", null, root))).Parse(context);

        assertEquals("androidapp://com.example.app", r.getCredentialKey());
        assertEquals(ids(user, pass), ids(r.getFillable()));
    }

    /** Fields across multiple windows are collected; identity unaffected. */
    @Test
    public void multipleWindows_fieldsCollectedFromAll() {
        Node user = editText("user").idEntry("username");
        Node pass = editText("pass").inputType(TEXT_PASSWORD);
        Node root1 = layout("root1").children(user);
        Node root2 = layout("root2").children(pass);

        Parser.Result r = new Parser(fillRequest(structure("com.example.app", null, root1, root2))).Parse(context);
        assertEquals("androidapp://com.example.app", r.getCredentialKey());
        assertEquals(ids(user, pass), ids(r.getFillable()));
    }

    /** SaveRequest path applies the same identity and partition rules (attack tree). */
    @Test
    public void saveRequest_attackTree_usesPackageAndNativeOnly() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(saveRequest(structure("com.evil.app", null, t.root))).Parse(context);

        assertEquals("androidapp://com.evil.app", r.getCredentialKey());
        assertEquals("com.evil.app", r.getDisplayValue());
        assertEquals(ids(t.nativeUser, t.nativePass), ids(r.getFillable()));
    }

    @Test
    public void saveRequest_trustedBrowser_usesWebKeyAndWebOnly() {
        MixedTree t = new MixedTree();
        Parser.Result r = new Parser(saveRequest(structure("com.android.chrome", null, t.root))).Parse(context);

        assertEquals("https://victim.com", r.getCredentialKey());
        assertEquals(ids(t.webUser, t.webPass), ids(r.getFillable()));
    }
}
