package com.cystack.locker.autofill.password

import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.oblador.keychain.DataStorePrefsStorage
import com.oblador.keychain.SecurityLevel
import com.oblador.keychain.cipherStorage.CipherStorage
import com.oblador.keychain.cipherStorage.CipherStorageKeystoreAesGcm
import com.oblador.keychain.resultHandler.ResultHandlerNonInteractive


class Keychain(reactContext: ReactApplicationContext) {
    private val LOG_TAG = "CystackKeychain"
    companion object {
        private const val SHARED_SERVICE = "W7S57TNBH5.com.cystack.lockerapp"

        /** User info written by JS (KeychainProtobufService.saveUserInfo): base64 protobuf. */
        const val USER_INFO_PROTO_SERVICE = "$SHARED_SERVICE.info.proto"

        /** Legacy user info (JSON), written by app versions before the protobuf migration. */
        const val USER_INFO_LEGACY_JSON_SERVICE = "$SHARED_SERVICE.info"
    }

    private val cipherStorage: CipherStorage = CipherStorageKeystoreAesGcm(reactContext, false)
    private val prefsStorage: DataStorePrefsStorage = DataStorePrefsStorage.getInstance(reactContext)

    /** Try to decrypt with provided storage. */
    fun getGenericPassword(service: String): String? {
        try {
            val resultSet = prefsStorage.getEncryptedEntry(service)
            if (resultSet == null) {
                return null
            }

            val handler = ResultHandlerNonInteractive()
            cipherStorage.decrypt(
                handler,
                service,
                resultSet.username!!,
                resultSet.password!!,
                SecurityLevel.ANY
            )
            val error = handler.error
            if (error != null) {
                Log.e(LOG_TAG, "Keychain handler error: $error")
                return null
            }
            if (handler.decryptionResult == null) {
                Log.e(LOG_TAG, "No decryption results and no error. Something deeply wrong!")
                return null
            }
            val decryptionResult = handler.decryptionResult!!
            return decryptionResult.password
        } catch (e: Throwable) {
            Log.e(LOG_TAG, "getGenericPassword: " + e.message)
        }
        return null
    }
}
