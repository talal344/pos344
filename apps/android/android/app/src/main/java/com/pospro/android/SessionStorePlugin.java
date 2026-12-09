package com.pospro.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "PosSessionStore")
public class SessionStorePlugin extends Plugin {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "pos-pro-auth";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";

    private SharedPreferences sessions() {
        return getContext().getSharedPreferences("pos-auth", Context.MODE_PRIVATE);
    }

    private String sessionName(PluginCall call) {
        String name = call.getString("key");
        if (name != null && name.matches("sb-[A-Za-z0-9._-]{1,200}")) return name;
        call.reject("Invalid auth storage key.");
        return null;
    }

    private SecretKey encryptionKey(boolean create) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    @PluginMethod
    public synchronized void get(PluginCall call) {
        String name = sessionName(call);
        if (name == null) return;
        JSObject result = new JSObject().put("value", JSONObject.NULL);
        String entry = sessions().getString(name, null);
        if (entry == null) {
            call.resolve(result);
            return;
        }
        try {
            SecretKey key = encryptionKey(false);
            if (key != null) {
                String[] parts = entry.split(":", 2);
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
                byte[] clear = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
                result.put("value", new String(clear, StandardCharsets.UTF_8));
            }
            call.resolve(result);
        } catch (GeneralSecurityException | IOException | RuntimeException e) {
            call.reject("Could not read the Android session.");
        }
    }

    @PluginMethod
    public synchronized void set(PluginCall call) {
        String name = sessionName(call);
        if (name == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("An auth storage value is required.");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, encryptionKey(true));
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            String entry = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" +
                    Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
            if (!sessions().edit().putString(name, entry).commit()) throw new IOException();
            call.resolve();
        } catch (GeneralSecurityException | IOException e) {
            call.reject("Could not save the Android session.");
        }
    }

    @PluginMethod
    public synchronized void remove(PluginCall call) {
        String name = sessionName(call);
        if (name == null) return;
        if (sessions().edit().remove(name).commit()) call.resolve();
        else call.reject("Could not clear the Android session.");
    }
}
