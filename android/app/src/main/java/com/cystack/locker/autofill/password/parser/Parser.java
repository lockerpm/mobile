package com.cystack.locker.autofill.password.parser;

import android.app.assist.AssistStructure;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.service.autofill.FillContext;
import android.service.autofill.FillRequest;
import android.service.autofill.SaveRequest;
import android.text.InputType;
import android.util.Log;


import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;

import com.cystack.locker.autofill.password.PasswordUtils;
import com.cystack.locker.autofill.password.Field;
import com.cystack.locker.autofill.password.TrustedBrowsers;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;


@RequiresApi(api = Build.VERSION_CODES.O)
public class Parser {
    private static final String TAG = "Parser";

    private final List<AssistStructure> structures;
    private final AssistStructure structure;
    private Result result;
    private String packageName;
    private String webDomain;
    private String webScheme;
    private final List<Field> collectedFields = new ArrayList<>();

    public FieldParser fieldParser = new FieldParser();

    public Parser(FillRequest request )
    {
        List<FillContext> fillContexts = request.getFillContexts();
        this.structures = fillContexts.stream()
                .map(FillContext::getStructure)
                .collect(Collectors.toList());
        this.structure = fillContexts.get(fillContexts.size() - 1).getStructure();
    }

    public Parser(SaveRequest request )
    {
        List<FillContext> fillContexts = request.getFillContexts();
        this.structures = fillContexts.stream()
                .map(FillContext::getStructure)
                .collect(Collectors.toList());
        this.structure = fillContexts.get(fillContexts.size() - 1).getStructure();
    }


    /**
     * Parse the latest structure.
     *
     * <p>Identity comes only from system-provided data: the package is
     * {@code structure.getActivityComponent().getPackageName()}; a web domain is only trusted when
     * that package is a verified browser (see {@link TrustedBrowsers}). Fields are partitioned so
     * that web-domain matches fill only web fields and package matches fill only native fields.
     */
    public Result Parse(Context context) {
        result = new Result();

        ComponentName component = structure.getActivityComponent();
        this.packageName = component != null ? component.getPackageName() : null;

        for(int i = 0 ; i < structure.getWindowNodeCount() ; i++) {
            AssistStructure.WindowNode node = structure.getWindowNodeAt(i);
            ParseNode(node.getRootViewNode(), false);
        }

        if (!PasswordUtils.isNullOrWhiteSpace(packageName)){
            result.packageName = packageName;
        }

        boolean trustedBrowser = !PasswordUtils.isNullOrWhiteSpace(packageName)
                && !PasswordUtils.isNullOrWhiteSpace(webDomain)
                && TrustedBrowsers.isTrustedBrowser(context, packageName);

        RequestIdentity identity = RequestIdentity.decide(packageName, webDomain, webScheme, trustedBrowser);
        result.identity = identity;

        if (identity == null) {
            // No system-provided package: never fill.
            result.fillable = null;
            return result;
        }

        // get fillable item, only from the partition matching the identity
        for (Field field : RequestIdentity.filterFields(collectedFields, identity.isWeb)) {
            fieldParser.addField(field);
        }
        fieldParser.parser();
        result.fillable = fieldParser.getFillableItem();


        return result;
    }

    private void ParseNode(AssistStructure.ViewNode node, boolean parentInsideWeb){
        recordWebDomain(node);
        boolean insideWeb = RequestIdentity.computeInsideWeb(
                parentInsideWeb,
                node.getHtmlInfo() != null,
                node.getWebDomain(),
                node.getClassName());

        // First try the explicit autofill hints...
        boolean haveAutofillHints = node.getAutofillHints() != null && node.getAutofillHints().length > 0;
        boolean isEditText = node.getClassName() != null && (node.getClassName().contains("EditText") || node.getClassName().contains("AutoCompleteTextView"));
        boolean isInputTag = node.getHtmlInfo() != null &&
                "input".equalsIgnoreCase(node.getHtmlInfo().getTag());

        boolean isInputType = false;
        int inputType = node.getInputType();
        int inputClass = inputType & InputType.TYPE_MASK_CLASS;
        int variation = inputType & InputType.TYPE_MASK_VARIATION;

        if ((inputClass == InputType.TYPE_CLASS_TEXT) || (
                inputClass == InputType.TYPE_CLASS_NUMBER &&
                        variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
        )) {
            isInputType = true;
        }

        boolean isEditable = (isInputType || isEditText || isInputTag || haveAutofillHints);

        // Never log node text: it can hold credentials.

        if (isEditable) {
            collectedFields.add(new Field(node, insideWeb));
        }
        for (int i = 0; i < node.getChildCount(); i++)
        {
            ParseNode(node.getChildAt(i), insideWeb);
        }
    }

    // Records the first web domain in the tree. It is only used if the requesting package is a
    // trusted browser (decided in Parse). Package identity is never taken from view content.
    private void recordWebDomain(AssistStructure.ViewNode node)
    {
        if (PasswordUtils.isNullOrWhiteSpace(webDomain) && !PasswordUtils.isNullOrWhiteSpace(node.getWebDomain())) {
            webDomain = node.getWebDomain();
            webScheme = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                webScheme = node.getWebScheme();
            }
        }
    }

    public static class Result {
        String packageName;
        RequestIdentity identity;
        List<Field> fillable;

        @Nullable
        public RequestIdentity getIdentity() {
            return identity;
        }
        /** Storage key for the quick-fill credential (https://domain or androidapp://package). */
        @Nullable
        public String getCredentialKey() {
            return identity != null ? identity.credentialKey : null;
        }
        /** Bare value passed to JS as the "url" extra (domain or package name). */
        @Nullable
        public String getDisplayValue() {
            return identity != null ? identity.displayValue : null;
        }
        @Nullable
        public String getPackageName() {
            return packageName;
        }
        public boolean isBlacklisted() {
            return identity == null || identity.isBlacklisted(PasswordUtils.BlacklistedUris);
        }
        public  List<Field> getFillable() {
            return fillable;
        }
    }
}
