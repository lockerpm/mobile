package com.cystack.locker.autofill.password;

import androidx.annotation.Nullable;

import java.nio.charset.StandardCharsets;

/**
 * Decoder for the user-info record written by the JS side
 * (app/utils/autofill.ios/keychainProtobuf.ts, {@code ProtobufEncoder.encodeUserInfo}).
 *
 * <p>Only the fields the autofill service needs are read: 1 = email, 3 = hashPass (both
 * length-delimited strings). Every other field is skipped by wire type. No Android framework
 * calls, so it can be unit tested on the JVM.
 */
public final class UserInfoProto {
    private static final int FIELD_EMAIL = 1;
    private static final int FIELD_HASH_PASS = 3;

    public final String email;
    public final String hashPass;

    private UserInfoProto(String email, String hashPass) {
        this.email = email;
        this.hashPass = hashPass;
    }

    /** @return the decoded record, or null if the bytes are malformed or email/hashPass is missing. */
    @Nullable
    public static UserInfoProto decode(@Nullable byte[] bytes) {
        if (bytes == null) {
            return null;
        }
        String email = null;
        String hashPass = null;
        int[] pos = {0};
        try {
            while (pos[0] < bytes.length) {
                long tag = readVarint(bytes, pos);
                int field = (int) (tag >>> 3);
                int wireType = (int) (tag & 0x7);
                if (wireType == 2) {
                    int length = (int) readVarint(bytes, pos);
                    if (length < 0 || pos[0] + length > bytes.length) {
                        return null;
                    }
                    if (field == FIELD_EMAIL || field == FIELD_HASH_PASS) {
                        String value = new String(bytes, pos[0], length, StandardCharsets.UTF_8);
                        if (field == FIELD_EMAIL) {
                            email = value;
                        } else {
                            hashPass = value;
                        }
                    }
                    pos[0] += length;
                } else if (wireType == 0) {
                    readVarint(bytes, pos);
                } else if (wireType == 1) {
                    pos[0] += 8;
                } else if (wireType == 5) {
                    pos[0] += 4;
                } else {
                    return null;
                }
            }
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (isBlank(email) || isBlank(hashPass)) {
            return null;
        }
        return new UserInfoProto(email, hashPass);
    }

    private static long readVarint(byte[] bytes, int[] pos) {
        long result = 0;
        int shift = 0;
        while (true) {
            if (pos[0] >= bytes.length || shift > 63) {
                throw new IllegalArgumentException("truncated varint");
            }
            byte b = bytes[pos[0]++];
            result |= (long) (b & 0x7f) << shift;
            if ((b & 0x80) == 0) {
                return result;
            }
            shift += 7;
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }
}
