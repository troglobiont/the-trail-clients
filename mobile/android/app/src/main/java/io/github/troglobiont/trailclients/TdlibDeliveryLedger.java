package io.github.troglobiont.trailclients;

import android.content.SharedPreferences;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONObject;

/** Durable receipt for each explicitly requested template or broadcast message. */
final class TdlibDeliveryLedger {
    private static final String PREFIX = "operation:";
    private final SharedPreferences storage;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, JSONObject> pending = new HashMap<>();
    private final Map<String, JSONObject> earlyReceipts = new LinkedHashMap<>();

    TdlibDeliveryLedger(SharedPreferences storage) {
        this.storage = storage;
        for (Map.Entry<String, ?> row : storage.getAll().entrySet()) {
            if (!row.getKey().startsWith(PREFIX) || !(row.getValue() instanceof String)) continue;
            try {
                JSONObject entry = new JSONObject((String)row.getValue());
                if (isPending(entry)) pending.put(entry.getString("key"), entry);
            } catch (Exception ignored) { }
        }
    }

    static String fingerprint(String text) throws Exception {
        byte[] bytes = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder value = new StringBuilder();
        for (byte b : bytes) value.append(String.format(Locale.US, "%02x", b & 255));
        return value.toString();
    }

    private static boolean isPending(JSONObject entry) {
        return "starting".equals(entry.optString("state")) || "pending".equals(entry.optString("state"));
    }

    synchronized String accountHint() { return storage.getString("account", ""); }
    synchronized void setAccount(String account) { storage.edit().putString("account", account).commit(); }

    synchronized JSONObject read(String key) throws Exception {
        String value = storage.getString(PREFIX + key, null);
        return value == null ? null : new JSONObject(value);
    }

    synchronized void checkDestination(JSONObject entry, String account, String peer, String hash) {
        if (!account.equals(entry.optString("account")) || !peer.equals(entry.optString("peer")) || !hash.equals(entry.optString("hash")))
            throw new IllegalArgumentException("Попытка отправки относится к другому сообщению или аккаунту");
    }

    private synchronized void save(JSONObject entry) throws Exception {
        String key = entry.getString("key");
        if (!storage.edit().putString(PREFIX + key, entry.toString()).commit())
            throw new IllegalStateException("Не удалось сохранить подтверждение отправки");
        if (isPending(entry)) pending.put(key, entry);
        else pending.remove(key);
        notifyAll();
    }

    synchronized JSONObject begin(String key, String account, String peer, String hash) throws Exception {
        JSONObject old = read(key);
        if (old != null) {
            checkDestination(old, account, peer, hash);
            if (!"failed".equals(old.optString("state"))) return old;
        }
        int sendingId;
        do { sendingId = random.nextInt(Integer.MAX_VALUE - 1) + 1; }
        while (hasSendingId(sendingId));
        JSONObject entry = new JSONObject().put("key", key).put("account", account).put("peer", peer).put("hash", hash)
            .put("sendingId", sendingId).put("state", "starting");
        save(entry);
        return entry;
    }

    private boolean hasSendingId(int sendingId) {
        for (JSONObject entry : pending.values()) if (entry.optInt("sendingId") == sendingId) return true;
        return false;
    }

    private static String receiptKey(String account, String peer, long id) { return account + ":" + peer + ":" + id; }
    private static boolean destination(JSONObject entry, String account, String peer) {
        return account.equals(entry.optString("account")) && peer.equals(entry.optString("peer"));
    }

    private static JSONObject receipt(JSONObject message, JSONObject failure) throws Exception {
        JSONObject state = message.optJSONObject("sending_state");
        JSONObject value = new JSONObject().put("messageId", Long.toString(message.getLong("id")));
        if (failure != null || state != null && "messageSendingStateFailed".equals(state.optString("@type"))) {
            JSONObject error = failure != null ? failure : state.optJSONObject("error");
            return value.put("state", "failed").put("code", error == null ? 0 : error.optInt("code"));
        }
        if (state != null) return value.put("state", "pending");
        if (message.optJSONObject("scheduling_state") != null || message.optLong("date") <= 0 || message.optLong("id") <= 0)
            return value.put("state", "pending");
        return value.put("state", "sent").put("date", message.getLong("date"));
    }

    private void apply(JSONObject entry, JSONObject receipt) throws Exception {
        String state = receipt.getString("state");
        if (!isPending(entry)) return;
        entry.put("state", state);
        if ("pending".equals(state)) entry.put("temporaryId", receipt.getString("messageId"));
        if ("sent".equals(state)) {
            entry.put("messageId", receipt.getString("messageId")).put("date", receipt.getLong("date"));
        }
        if ("failed".equals(state)) entry.put("code", receipt.optInt("code")).put("temporaryId", receipt.getString("messageId"));
        save(entry);
    }

    synchronized void accept(String key, JSONObject message) throws Exception {
        JSONObject entry = read(key);
        if (entry == null || !isPending(entry) || !entry.getString("peer").equals(Long.toString(message.optLong("chat_id")))) return;
        JSONObject receipt = receipt(message, null);
        if ("pending".equals(receipt.optString("state"))) {
            JSONObject early = earlyReceipts.remove(receiptKey(entry.getString("account"), entry.getString("peer"), message.getLong("id")));
            if (early != null) receipt = early;
        }
        apply(entry, receipt);
    }

    synchronized void observeNew(String account, JSONObject message) throws Exception {
        JSONObject sending = message.optJSONObject("sending_state");
        int sendingId = sending == null ? 0 : sending.optInt("sending_id");
        if (sendingId == 0) return;
        String peer = Long.toString(message.optLong("chat_id"));
        for (JSONObject entry : pending.values()) {
            if (destination(entry, account, peer) && entry.optInt("sendingId") == sendingId) {
                accept(entry.getString("key"), message);
                return;
            }
        }
    }

    synchronized void observeTerminal(String account, long oldId, JSONObject message, JSONObject failure) throws Exception {
        String peer = Long.toString(message.optLong("chat_id"));
        JSONObject value = receipt(message, failure);
        boolean awaitingResponse = false;
        for (JSONObject entry : pending.values()) {
            if (!destination(entry, account, peer)) continue;
            if (Long.toString(oldId).equals(entry.optString("temporaryId"))) {
                apply(entry, value);
                return;
            }
            if ("starting".equals(entry.optString("state"))) awaitingResponse = true;
        }
        if (awaitingResponse) {
            if (earlyReceipts.size() >= 100) earlyReceipts.remove(earlyReceipts.keySet().iterator().next());
            earlyReceipts.put(receiptKey(account, peer, oldId), value);
        }
    }

    synchronized void reject(String key, int code) throws Exception {
        JSONObject entry = read(key);
        if (entry != null && "starting".equals(entry.optString("state"))) {
            entry.put("state", "failed").put("code", code);
            save(entry);
        }
    }

    synchronized JSONObject awaitReceipt(String key, long timeoutMillis) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + timeoutMillis;
        JSONObject entry = read(key);
        while (entry != null && isPending(entry)) {
            long remaining = deadline - android.os.SystemClock.elapsedRealtime();
            if (remaining <= 0) break;
            wait(remaining);
            entry = read(key);
        }
        return result(entry);
    }

    static JSONObject result(JSONObject entry) throws Exception {
        if (entry == null) return new JSONObject().put("delivery", "unknown").put("reason", "native-missing");
        if ("sent".equals(entry.optString("state"))) {
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            return new JSONObject().put("delivery", "sent").put("messageId", entry.getString("messageId"))
                .put("sentAt", format.format(new Date(entry.getLong("date") * 1000L))).put("transport", "tdlib");
        }
        if ("failed".equals(entry.optString("state"))) return new JSONObject().put("delivery", "not-sent")
            .put("reason", "native-rejected").put("code", entry.optInt("code"));
        return new JSONObject().put("delivery", "unknown").put("reason", "native-pending");
    }
}
