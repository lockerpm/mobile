package com.cystack.locker.autofill.password;

import android.util.Base64;
import android.util.Log;
import com.facebook.react.bridge.ReactApplicationContext;
import org.json.JSONObject;


public class AutofillDataKeychain {
    private static final String TAG = "AutofillDataKeychain";

    // Data used by autofill service
    public String email;
    public String hashPass;
    public boolean isLoggedInPw = false;

    private Keychain keychain;


    public AutofillDataKeychain(ReactApplicationContext reactContext) {
        keychain = new Keychain(reactContext);
        getAutoFillEntriesForDomain();
    }

    public void getAutoFillEntriesForDomain() {
        // Current format: base64 protobuf written by KeychainProtobufService.saveUserInfo (JS).
        if (readProtoUserInfo()) {
            return;
        }
        // Legacy format: JSON written by app versions before the protobuf migration.
        if (readLegacyJsonUserInfo()) {
            return;
        }
        Log.w(TAG, "No autofill user info in keychain; quick-fill store stays closed");
    }

    private boolean readProtoUserInfo() {
        try {
            String base64 = keychain.getGenericPassword(Keychain.USER_INFO_PROTO_SERVICE);
            if (base64 == null) {
                return false;
            }
            UserInfoProto info = UserInfoProto.decode(Base64.decode(base64, Base64.DEFAULT));
            if (info == null) {
                Log.e(TAG, "Autofill user info (protobuf) could not be decoded");
                return false;
            }
            this.email = info.email;
            this.hashPass = info.hashPass;
            this.isLoggedInPw = true;
            return true;
        } catch (Exception ex) {
            Log.e(TAG, "readProtoUserInfo: " + ex.getMessage());
            return false;
        }
    }

    private boolean readLegacyJsonUserInfo() {
        try {
            String itemString = keychain.getGenericPassword(Keychain.USER_INFO_LEGACY_JSON_SERVICE);
            if (itemString == null) {
                return false;
            }
            JSONObject jsonObject = new JSONObject(itemString);
            this.email = jsonObject.getString("email");
            this.hashPass = jsonObject.getString("hashPass");
            this.isLoggedInPw = true;
            return true;
        } catch (Exception ex) {
            Log.e(TAG, "readLegacyJsonUserInfo: " + ex.getMessage());
            return false;
        }
    }
}
