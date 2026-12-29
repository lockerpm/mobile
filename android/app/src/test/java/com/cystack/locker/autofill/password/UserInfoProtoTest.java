package com.cystack.locker.autofill.password;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

/** Mirrors ProtobufEncoder.encodeUserInfo in app/utils/autofill.ios/keychainProtobuf.ts. */
public class UserInfoProtoTest {

    private static void varint(ByteArrayOutputStream out, long value) {
        while ((value & ~0x7FL) != 0) {
            out.write((int) ((value & 0x7F) | 0x80));
            value >>>= 7;
        }
        out.write((int) value);
    }

    private static void string(ByteArrayOutputStream out, int field, String value) {
        byte[] b = value.getBytes(StandardCharsets.UTF_8);
        varint(out, (field << 3) | 2);
        varint(out, b.length);
        out.write(b, 0, b.length);
    }

    private static void uint(ByteArrayOutputStream out, int field, long value) {
        varint(out, field << 3);
        varint(out, value);
    }

    /** Same field order and types as the JS encoder; Android passes only email and hashPass. */
    private static byte[] encode(String email, String hashPass, long kdfIterations) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        string(out, 1, email);
        string(out, 2, "");       // avatar (undefined on Android -> "")
        string(out, 3, hashPass);
        string(out, 4, "");       // token
        string(out, 5, "");       // language
        uint(out, 6, 0);          // faceIdEnabled
        uint(out, 7, 1);          // isFree
        uint(out, 8, 0);          // kdf
        uint(out, 9, kdfIterations);
        uint(out, 10, 0);
        uint(out, 11, 0);
        uint(out, 12, 0);
        return out.toByteArray();
    }

    @Test
    public void decodesEmailAndHashPass() {
        UserInfoProto info = UserInfoProto.decode(encode("user@example.com", "aGFzaA==", 600000));
        assertNotNull(info);
        assertEquals("user@example.com", info.email);
        assertEquals("aGFzaA==", info.hashPass);
    }

    @Test
    public void decodesUtf8Email() {
        UserInfoProto info = UserInfoProto.decode(encode("người@ví-dụ.vn", "h", 1));
        assertNotNull(info);
        assertEquals("người@ví-dụ.vn", info.email);
    }

    @Test
    public void missingHashPassReturnsNull() {
        assertNull(UserInfoProto.decode(encode("user@example.com", "", 1)));
    }

    @Test
    public void nullOrEmptyReturnsNull() {
        assertNull(UserInfoProto.decode(null));
        assertNull(UserInfoProto.decode(new byte[0]));
    }

    @Test
    public void truncatedInputReturnsNull() {
        byte[] full = encode("user@example.com", "hash", 1);
        byte[] cut = new byte[5];
        System.arraycopy(full, 0, cut, 0, cut.length);
        assertNull(UserInfoProto.decode(cut));
    }

    @Test
    public void legacyJsonBytesAreRejected() {
        byte[] json = "{\"email\":\"a@b.c\",\"hashPass\":\"x\"}".getBytes(StandardCharsets.UTF_8);
        assertNull(UserInfoProto.decode(json));
    }
}
