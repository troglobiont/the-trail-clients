package io.github.troglobiont.trailclients;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Device-only Telegram API configuration and TDLib database encryption key. */
final class TdlibVault {
    private static final String ALIAS = "trail-tdlib-v1";
    private final Context context;

    TdlibVault(Context context) { this.context = context.getApplicationContext(); }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return ((KeyStore.SecretKeyEntry)store.getEntry(ALIAS, null)).getSecretKey();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    synchronized JSONObject load() throws Exception {
        String stored = context.getSharedPreferences("trail-tdlib", Context.MODE_PRIVATE).getString("configuration", "");
        if (stored.isEmpty()) return null;
        String[] parts = stored.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
    }

    synchronized JSONObject configure(int apiId, String apiHash, boolean allowChange) throws Exception {
        JSONObject current = load();
        if (current != null) {
            if (current.getInt("apiId") == apiId && current.getString("apiHash").equals(apiHash)) return current;
            if (!allowChange) throw new IllegalStateException("Сначала выйди из Telegram на этом устройстве");
        }
        String encodedKey;
        if (current == null) {
            byte[] databaseKey = new byte[32];
            new SecureRandom().nextBytes(databaseKey);
            encodedKey = Base64.encodeToString(databaseKey, Base64.NO_WRAP);
        } else encodedKey = current.getString("databaseKey");
        JSONObject config = new JSONObject().put("apiId", apiId).put("apiHash", apiHash).put("databaseKey", encodedKey);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String encrypted = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipher.doFinal(config.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!context.getSharedPreferences("trail-tdlib", Context.MODE_PRIVATE).edit().putString("configuration", encrypted).commit())
            throw new IllegalStateException("Не удалось сохранить конфигурацию Telegram");
        return config;
    }
}
