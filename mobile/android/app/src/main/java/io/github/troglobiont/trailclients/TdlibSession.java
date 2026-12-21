package io.github.troglobiont.trailclients;

import android.content.Context;
import android.os.Build;
import java.io.File;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.drinkless.tdlib.JsonClient;
import org.json.JSONArray;
import org.json.JSONObject;

/** A single process-wide TDLib client. Only the receiver thread calls receive(). */
final class TdlibSession {
    private static TdlibSession instance;
    static synchronized TdlibSession get(Context context) {
        if (instance == null) instance = new TdlibSession(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final TdlibVault vault;
    private final TdlibDeliveryLedger deliveries;
    private final java.util.Set<Long> observedPeers = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, CompletableFuture<JSONObject>> requests = new ConcurrentHashMap<>();
    private volatile int clientId;
    private volatile String authState = "not-configured";
    private volatile String connectionState = "connectionStateWaitingForNetwork";
    private volatile String authError = "";
    private volatile JSONObject account;
    private volatile JSONObject configuration;
    private volatile Consumer<JSONObject> updates;
    private boolean receiverStarted;
    private volatile boolean parametersSent;
    private final java.util.Set<String> loadedDialogLists = ConcurrentHashMap.newKeySet();
    private volatile long openedChat;
    private final Object chatLock = new Object();

    private TdlibSession(Context context) {
        this.context = context;
        this.vault = new TdlibVault(context);
        this.deliveries = new TdlibDeliveryLedger(context.getSharedPreferences("trail-tdlib-deliveries", Context.MODE_PRIVATE));
    }

    static JSONObject object(String type, Object... fields) throws Exception {
        JSONObject result = new JSONObject().put("@type", type);
        for (int i = 0; i < fields.length; i += 2) result.put((String)fields[i], fields[i+1]);
        return result;
    }

    void setUpdates(Consumer<JSONObject> consumer) { updates = consumer; }

    synchronized void configure(String apiId, String apiHash) throws Exception {
        if (!apiId.matches("[1-9][0-9]{0,9}") || !apiHash.matches("[0-9a-fA-F]{32}"))
            throw new IllegalArgumentException("Проверь API ID и API hash Telegram");
        configuration = vault.configure(Integer.parseInt(apiId), apiHash, clientId == 0 || "authorizationStateWaitTdlibParameters".equals(authState));
        authError = "";
        ensureStarted();
        if ("authorizationStateWaitTdlibParameters".equals(authState)) applyParameters();
    }

    private synchronized void ensureStarted() throws Exception {
        if (clientId != 0) return;
        if (configuration == null) configuration = vault.load();
        if (configuration == null) return;
        if (!receiverStarted) {
            JsonClient.execute(object("setLogVerbosityLevel", "new_verbosity_level", 0).toString());
            JsonClient.execute(object("setLogStream", "log_stream", object("logStreamEmpty")).toString());
            Thread receiver = new Thread(this::receiveLoop, "trail-tdlib-receiver");
            receiver.setDaemon(true);
            receiver.start();
            receiverStarted = true;
        }
        account = null;
        authError = "";
        parametersSent = false;
        authState = "initializing";
        clientId = JsonClient.createClientId();
        JsonClient.send(clientId, object("getAuthorizationState").toString());
    }

    private void receiveLoop() {
        while (true) {
            try {
                String raw = JsonClient.receive(1.0);
                if (raw == null) continue;
                JSONObject update = new JSONObject(raw);
                if (update.optInt("@client_id", 0) != clientId) continue;
                String extra = update.optString("@extra", "");
                if (!extra.isEmpty()) {
                    CompletableFuture<JSONObject> future = requests.remove(extra);
                    if (future != null) future.complete(update);
                    continue;
                }
                String type = update.optString("@type");
                if ("updateAuthorizationState".equals(type)) authorization(update.getJSONObject("authorization_state"));
                else if (type.startsWith("authorizationState")) authorization(update);
                else if ("updateConnectionState".equals(type)) connectionState = update.getJSONObject("state").optString("@type");
                else if ("updateMessageInteractionInfo".equals(type)) {
                    long chat = update.optLong("chat_id");
                    if (chat > 0 && observedPeers.contains(chat)) notifyReactions(chat, update.optLong("message_id"), update.optJSONObject("interaction_info"));
                }
                else if (type.equals("updateNewMessage") || type.equals("updateMessageSendSucceeded") || type.equals("updateMessageSendFailed")
                        || type.equals("updateChatLastMessage") || type.equals("updateChatReadInbox") || type.equals("updateChatReadOutbox")
                        || type.equals("updateDeleteMessages") || type.equals("updateMessageContent") || type.equals("updateMessageEdited")) {
                    JSONObject msg = update.optJSONObject("message");
                    long chat = msg == null ? update.optLong("chat_id") : msg.optLong("chat_id");
                    if (msg != null) {
                        JSONObject current = account;
                        String senderAccount = current == null ? deliveries.accountHint() : current.optString("peerId");
                        if (!senderAccount.isEmpty()) {
                            if (type.equals("updateNewMessage")) deliveries.observeNew(senderAccount, msg);
                            else if (type.equals("updateMessageSendSucceeded") || type.equals("updateMessageSendFailed"))
                                deliveries.observeTerminal(senderAccount, update.optLong("old_message_id"), msg, update.optJSONObject("error"));
                        }
                    }
                    // Never deliver arbitrary Telegram chat contents to the WebView through updates.
                    if (chat > 0 && observedPeers.contains(chat)) notifyUpdate("chat", chat);
                }
            } catch (Exception error) {
                authError = "Не удалось обработать обновление Telegram";
            }
        }
    }

    private void notifyUpdate(String kind, long chat) {
        Consumer<JSONObject> listener = updates;
        if (listener == null) return;
        try { listener.accept(new JSONObject().put("kind", kind).put("peerId", chat > 0 ? Long.toString(chat) : "")); }
        catch (Exception ignored) { }
    }

    private void notifyReactions(long chat, long messageId, JSONObject interaction) {
        Consumer<JSONObject> listener = updates;
        if (listener == null || messageId == 0) return;
        try {
            listener.accept(new JSONObject().put("kind", "reactions").put("peerId", Long.toString(chat))
                .put("messageId", Long.toString(messageId)).put("reactions", projectReactions(interaction)));
        } catch (Exception ignored) { }
    }

    static JSONArray projectReactions(JSONObject interaction) throws Exception {
        JSONArray result = new JSONArray();
        JSONObject info = interaction == null ? null : interaction.optJSONObject("reactions");
        JSONArray reactions = info == null ? null : info.optJSONArray("reactions");
        if (reactions == null) return result;
        for (int i = 0; i < reactions.length(); i++) {
            JSONObject reaction = reactions.optJSONObject(i);
            if (reaction == null || reaction.optInt("total_count") <= 0) continue;
            JSONObject type = reaction.optJSONObject("type");
            if (type == null) continue;
            String kind, emoji;
            switch (type.optString("@type")) {
                case "reactionTypeEmoji": kind = "emoji"; emoji = type.optString("emoji"); break;
                case "reactionTypeCustomEmoji": kind = "custom"; emoji = "✦"; break;
                case "reactionTypePaid": kind = "paid"; emoji = "⭐"; break;
                default: continue;
            }
            if (!emoji.isEmpty()) result.put(new JSONObject().put("emoji", emoji).put("kind", kind)
                .put("count", reaction.optInt("total_count")).put("chosen", reaction.optBoolean("is_chosen")));
        }
        return result;
    }

    static JSONArray projectReactionOptions(JSONObject available, JSONArray current) throws Exception {
        java.util.LinkedHashMap<String, Boolean> options = new java.util.LinkedHashMap<>();
        for (int i = 0; i < current.length(); i++) {
            JSONObject reaction = current.optJSONObject(i);
            if (reaction != null && "emoji".equals(reaction.optString("kind")) && reaction.optBoolean("chosen"))
                options.put(reaction.getString("emoji"), true);
        }
        for (String group : new String[]{"top_reactions", "recent_reactions", "popular_reactions"}) {
            JSONArray reactions = available.optJSONArray(group);
            if (reactions == null) continue;
            for (int i = 0; i < reactions.length(); i++) {
                JSONObject option = reactions.optJSONObject(i);
                if (option == null || option.optBoolean("needs_premium")) continue;
                JSONObject type = option.optJSONObject("type");
                if (type != null && "reactionTypeEmoji".equals(type.optString("@type")) && !type.optString("emoji").isEmpty())
                    options.putIfAbsent(type.getString("emoji"), false);
            }
        }
        JSONArray result = new JSONArray();
        for (java.util.Map.Entry<String, Boolean> option : options.entrySet())
            result.put(new JSONObject().put("emoji", option.getKey()).put("chosen", option.getValue()));
        return result;
    }

    private synchronized void authorization(JSONObject value) throws Exception {
        authState = value.optString("@type");
        if ("authorizationStateWaitTdlibParameters".equals(authState)) applyParameters();
        if ("authorizationStateLoggingOut".equals(authState) || "authorizationStateWaitPhoneNumber".equals(authState)) deliveries.setAccount("");
        if ("authorizationStateClosed".equals(authState)) {
            clientId = 0; account = null; openedChat = 0; observedPeers.clear(); loadedDialogLists.clear();
            for (CompletableFuture<JSONObject> pending : requests.values()) pending.completeExceptionally(new IllegalStateException("Сессия Telegram закрыта"));
            requests.clear();
        }
        notifyUpdate("status", 0);
    }

    private synchronized void applyParameters() throws Exception {
        if (!parametersSent) {
            parametersSent = true;
            File root = new File(context.getNoBackupFilesDir(), "telegram-tdlib");
            if (!root.isDirectory() && !root.mkdirs()) throw new IllegalStateException("Не удалось создать хранилище Telegram");
            JSONObject config = configuration;
            CompletableFuture<JSONObject> pending = sendAsync(object("setTdlibParameters",
                "use_test_dc", false, "database_directory", new File(root, "db").getPath(),
                "files_directory", new File(root, "files").getPath(), "database_encryption_key", config.getString("databaseKey"),
                "use_file_database", true, "use_chat_info_database", true, "use_message_database", true,
                "use_secret_chats", false, "api_id", config.getInt("apiId"), "api_hash", config.getString("apiHash"),
                "system_language_code", "ru", "device_model", Build.MODEL, "system_version", "Android " + Build.VERSION.RELEASE,
                "application_version", "THE.TRAIL Clients 0.1.186"));
            pending.thenAccept(response -> {
                if ("error".equals(response.optString("@type"))) {
                    parametersSent = false;
                    authError = "Telegram отклонил параметры API (" + response.optInt("code") + ")";
                    notifyUpdate("status", 0);
                }
            });
        }
    }

    private CompletableFuture<JSONObject> sendAsync(JSONObject query) throws Exception {
        int current = clientId;
        if (current == 0) throw new IllegalStateException("Telegram не подключён");
        String key = UUID.randomUUID().toString();
        CompletableFuture<JSONObject> future = new CompletableFuture<>();
        requests.put(key, future);
        query.put("@extra", key);
        try { JsonClient.send(current, query.toString()); }
        catch (Exception | LinkageError error) { requests.remove(key); throw error; }
        return future;
    }

    private JSONObject request(JSONObject query) throws Exception {
        CompletableFuture<JSONObject> future = sendAsync(query);
        try {
            JSONObject response = future.get(45, TimeUnit.SECONDS);
            if ("error".equals(response.optString("@type"))) throw new TdError(response.optInt("code"), response.optString("message"));
            return response;
        } finally { requests.remove(query.optString("@extra")); }
    }

    static final class TdError extends Exception {
        final int code;
        TdError(int code, String message) { super("Telegram (" + code + "): " + message); this.code = code; }
    }

    JSONObject status() throws Exception {
        ensureStarted();
        JSONObject result = new JSONObject().put("available", true).put("state", authState)
            .put("connection", connectionState).put("error", authError);
        if ("authorizationStateReady".equals(authState)) result.put("account", getAccount());
        return result;
    }

    private JSONObject getAccount() throws Exception {
        if (!"authorizationStateReady".equals(authState)) throw new IllegalStateException("Войди в Telegram на этом устройстве");
        JSONObject current = account;
        if (current != null) return current;
        JSONObject me = request(object("getMe"));
        current = new JSONObject().put("peerId", Long.toString(me.getLong("id")))
            .put("displayName", (me.optString("first_name") + " " + me.optString("last_name")).trim());
        account = current;
        deliveries.setAccount(current.getString("peerId"));
        return current;
    }

    void authenticate(String step, String value) throws Exception {
        ensureStarted();
        if (value == null || value.isEmpty() || value.length() > 512) throw new IllegalArgumentException("Заполни поле входа");
        JSONObject query;
        switch (step) {
            case "phone":
                requireState("authorizationStateWaitPhoneNumber");
                if (!value.matches("\\+[1-9][0-9]{6,14}")) throw new IllegalArgumentException("Укажи номер в международном формате");
                query = object("setAuthenticationPhoneNumber", "phone_number", value); break;
            case "code": requireState("authorizationStateWaitCode"); query = object("checkAuthenticationCode", "code", value); break;
            case "password": requireState("authorizationStateWaitPassword"); query = object("checkAuthenticationPassword", "password", value); break;
            case "email": requireState("authorizationStateWaitEmailAddress"); query = object("setAuthenticationEmailAddress", "email_address", value); break;
            case "email-code": requireState("authorizationStateWaitEmailCode"); query = object("checkAuthenticationEmailCode", "code", object("emailAddressAuthenticationCode", "code", value)); break;
            default: throw new IllegalArgumentException("Неизвестный шаг авторизации");
        }
        request(query);
    }

    private void requireState(String expected) {
        if (!expected.equals(authState)) throw new IllegalStateException("Состояние входа изменилось, обнови экран Telegram");
    }

    void logout() throws Exception {
        ensureStarted();
        if (clientId != 0) request(object("logOut"));
    }

    private long peer(String value) {
        if (value == null || !value.matches("[1-9][0-9]{0,15}")) throw new IllegalArgumentException("Проверь привязку Telegram");
        long parsed = Long.parseLong(value);
        if (parsed > 9007199254740991L) throw new IllegalArgumentException("Некорректный Telegram ID");
        return parsed;
    }

    private void requireAccount(String expected) throws Exception {
        if (!getAccount().getString("peerId").equals(expected)) throw new IllegalStateException("В Telegram выбран другой аккаунт. Проверь привязку");
    }

    private JSONObject privateChat(long peer, boolean create) throws Exception {
        JSONObject chat;
        try { chat = request(object("getChat", "chat_id", peer)); }
        catch (TdError error) {
            if (!create || error.code!=400) throw error;
            // Load existing dialogs to make users known to this newly authorized instance.
            loadDialogs();
            chat = request(object("createPrivateChat", "user_id", peer, "force", false));
        }
        JSONObject type = chat.getJSONObject("type");
        if (!"chatTypePrivate".equals(type.optString("@type")) || type.optLong("user_id") != peer)
            throw new IllegalArgumentException("Этот чат не соответствует привязке клиента");
        return chat;
    }

    static JSONObject projectRecipient(JSONObject user, String ownAccount) throws Exception {
        JSONObject type = user.optJSONObject("type");
        long id = user.optLong("id");
        if (id <= 0 || id > 9007199254740991L || Long.toString(id).equals(ownAccount) ||
            type == null || !"userTypeRegular".equals(type.optString("@type")) || !user.optBoolean("have_access")) return null;
        String name = (user.optString("first_name") + " " + user.optString("last_name")).trim();
        JSONObject usernames = user.optJSONObject("usernames");
        JSONArray active = usernames == null ? null : usernames.optJSONArray("active_usernames");
        String username = active == null ? "" : active.optString(0, "");
        if (name.isEmpty()) name = username.isEmpty() ? "Пользователь Telegram" : "@" + username;
        return new JSONObject().put("peerId", Long.toString(id)).put("displayName", name)
            .put("username", username.isEmpty() ? JSONObject.NULL : username);
    }

    private void addRecipient(java.util.Map<String, JSONObject> results, JSONObject user, String ownAccount) throws Exception {
        JSONObject recipient = projectRecipient(user, ownAccount);
        if (recipient != null && results.size() < 10) results.putIfAbsent(recipient.getString("peerId"), recipient);
    }

    private void addSearchUsers(java.util.Map<String, JSONObject> results, JSONArray ids, String account) throws Exception {
        if (ids == null) return;
        for (int i = 0; i < ids.length() && results.size() < 10; i++) {
            long id = ids.optLong(i);
            if (id <= 0 || results.containsKey(Long.toString(id)) || Long.toString(id).equals(account)) continue;
            try { addRecipient(results, request(object("getUser", "user_id", id)), account); }
            catch (TdError error) { if (error.code != 400 && error.code != 404) throw error; }
        }
    }

    private void addSearchChat(java.util.Map<String, JSONObject> results, JSONObject chat, String account) throws Exception {
        JSONObject type = chat.optJSONObject("type");
        if (type == null || !"chatTypePrivate".equals(type.optString("@type"))) return;
        long userId = type.optLong("user_id");
        if (userId <= 0 || results.containsKey(Long.toString(userId)) || Long.toString(userId).equals(account)) return;
        try { addRecipient(results, request(object("getUser", "user_id", userId)), account); }
        catch (TdError error) { if (error.code != 400 && error.code != 404) throw error; }
    }

    private void addSearchChats(java.util.Map<String, JSONObject> results, JSONArray ids, String account) throws Exception {
        if (ids == null) return;
        for (int i = 0; i < ids.length() && results.size() < 10; i++) {
            long id = ids.optLong(i);
            if (id <= 0 || results.containsKey(Long.toString(id)) || Long.toString(id).equals(account)) continue;
            try { addSearchChat(results, request(object("getChat", "chat_id", id)), account); }
            catch (TdError error) { if (error.code != 400 && error.code != 404) throw error; }
        }
    }

    JSONObject searchRecipients(String expectedAccount, String rawQuery) throws Exception {
        requireAccount(expectedAccount);
        String query = rawQuery == null ? "" : rawQuery.trim().replaceAll("\\s+", " ");
        if (query.length() < 2 || query.length() > 120) throw new IllegalArgumentException("Введи имя, @username или телефон с кодом страны");
        if (query.matches("(?i)^(https?://)?(t\\.me|telegram\\.me)/.+"))
            query = query.replaceFirst("(?i)^(https?://)?(t\\.me|telegram\\.me)/", "@").replaceFirst("[/?#].*$", "");
        java.util.Map<String, JSONObject> results = new java.util.LinkedHashMap<>();
        if (query.startsWith("+")) {
            String phone = query.replaceAll("[ ()-]", "");
            if (!phone.matches("\\+[1-9][0-9]{6,14}")) throw new IllegalArgumentException("Проверь номер с кодом страны");
            try { addRecipient(results, request(object("searchUserByPhoneNumber", "phone_number", phone, "only_local", false)), expectedAccount); }
            catch (TdError error) { if (error.code != 404 && error.code != 400) throw error; }
        } else if (query.startsWith("@")) {
            String username = query.substring(1);
            if (!username.matches("[A-Za-z0-9_]{2,32}")) throw new IllegalArgumentException("Проверь @username");
            try { addSearchChat(results, request(object("searchPublicChat", "username", username)), expectedAccount); }
            catch (TdError error) { if (error.code != 400 && error.code != 404) throw error; }
        } else {
            addSearchUsers(results, request(object("searchContacts", "query", query, "limit", 30)).optJSONArray("user_ids"), expectedAccount);
            if (results.size() < 10) addSearchChats(results, request(object("searchChats", "query", query, "limit", 30)).optJSONArray("chat_ids"), expectedAccount);
            if (results.size() < 10) {
                try { addSearchChats(results, request(object("searchChatsOnServer", "query", query, "limit", 30)).optJSONArray("chat_ids"), expectedAccount); }
                catch (TdError error) { if (results.isEmpty()) throw error; }
            }
            if (results.isEmpty()) addSearchChats(results, request(object("searchPublicChats", "query", query)).optJSONArray("chat_ids"), expectedAccount);
        }
        JSONArray contacts = new JSONArray();
        for (JSONObject recipient : results.values()) contacts.put(recipient);
        return new JSONObject().put("contacts", contacts);
    }

    JSONObject verifyRecipient(String expectedAccount, String peerId) throws Exception {
        requireAccount(expectedAccount);
        long userId = peer(peerId);
        JSONObject recipient = projectRecipient(request(object("getUser", "user_id", userId)), expectedAccount);
        if (recipient == null || !peerId.equals(recipient.getString("peerId"))) throw new IllegalArgumentException("Получатель Telegram недоступен");
        privateChat(userId, true);
        observedPeers.add(userId);
        return new JSONObject().put("contact", recipient);
    }

    private void loadDialogs() throws Exception {
        for (String type : new String[]{"chatListMain", "chatListArchive"}) {
            if (loadedDialogLists.contains(type)) continue;
            for (int page = 0; page < 10; page++) {
                try { request(object("loadChats", "chat_list", object(type), "limit", 100)); }
                catch (TdError error) {
                    if (error.code != 404) throw error;
                    loadedDialogLists.add(type);
                    break;
                }
            }
        }
    }

    JSONObject summaries(String expectedAccount, JSONArray peers) throws Exception {
        requireAccount(expectedAccount);
        if (peers.length() > 150) throw new IllegalArgumentException("Список чатов слишком большой");
        loadDialogs();
        JSONArray result = new JSONArray();
        for (int i=0; i<peers.length(); i++) {
            long user = peer(peers.getString(i));
            observedPeers.add(user);
            try {
                JSONObject chat = privateChat(user, false);
                JSONObject summary = new JSONObject().put("peerId", Long.toString(user)).put("unread", chat.optInt("unread_count"));
                JSONObject last = chat.optJSONObject("last_message");
                if (last != null) summary.put("last", projectMessage(last, chat.optLong("last_read_outbox_message_id")));
                result.put(summary);
            } catch (TdError error) { if (error.code != 400) throw error; }
        }
        return new JSONObject().put("chats", result);
    }

    private void openChat(long chat) throws Exception {
        synchronized (chatLock) {
            if (openedChat == chat) return;
            if (openedChat != 0) request(object("closeChat", "chat_id", openedChat));
            request(object("openChat", "chat_id", chat));
            openedChat = chat;
        }
    }

    void closeChat() throws Exception {
        synchronized (chatLock) {
            if (openedChat != 0 && clientId != 0 && "authorizationStateReady".equals(authState))
                request(object("closeChat", "chat_id", openedChat));
            openedChat = 0;
        }
    }

    JSONObject history(String expectedAccount, String peerId, String before) throws Exception {
        requireAccount(expectedAccount);
        JSONObject chat = privateChat(peer(peerId), true);
        long chatId = chat.getLong("id");
        observedPeers.add(chatId);
        long from = before == null || before.isEmpty() ? 0 : peer(before);
        openChat(chatId);
        JSONObject response = request(object("getChatHistory", "chat_id", chatId, "from_message_id", from,
            "offset", 0, "limit", 40, "only_local", false));
        JSONArray raw = response.getJSONArray("messages"), messages = new JSONArray(), seen = new JSONArray();
        for (int i=0; i<raw.length(); i++) {
            JSONObject message = raw.optJSONObject(i);
            if (message == null || message.optLong("chat_id") != chatId) continue;
            messages.put(projectMessage(message, chat.optLong("last_read_outbox_message_id")));
            if (!message.optBoolean("is_outgoing")) seen.put(message.getLong("id"));
        }
        if (seen.length() > 0) {
            try { request(object("viewMessages", "chat_id", chatId, "message_ids", seen,
                "source", object("messageSourceChatHistory"), "force_read", true)); }
            catch (TdError ignored) { }
        }
        return new JSONObject().put("messages", messages).put("hasMore", raw.length() > 0);
    }

    JSONObject sendText(String expectedAccount, String peerId, String text) throws Exception {
        requireAccount(expectedAccount);
        if (text == null || text.trim().isEmpty() || text.codePointCount(0,text.length()) > 4096)
            throw new IllegalArgumentException("Сообщение пустое или слишком длинное");
        JSONObject chat = privateChat(peer(peerId), true);
        JSONObject content = object("inputMessageText", "text", object("formattedText", "text", text, "entities", new JSONArray()), "clear_draft", false);
        JSONObject message = request(object("sendMessage", "chat_id", chat.getLong("id"), "input_message_content", content));
        return new JSONObject().put("message", projectMessage(message, chat.optLong("last_read_outbox_message_id")));
    }

    JSONObject sendConfirmed(String expectedAccount, String peerId, String text, String operationKey, boolean resumeOnly) throws Exception {
        requireAccount(expectedAccount);
        if (operationKey == null || !operationKey.matches("message-[a-zA-Z0-9-]{1,80}") || text == null || text.trim().isEmpty() ||
            text.codePointCount(0, text.length()) > 4096) throw new IllegalArgumentException("Проверь параметры отправки");
        long destination = peer(peerId);
        String hash = TdlibDeliveryLedger.fingerprint(text);
        JSONObject previous = deliveries.read(operationKey);
        if (previous != null) {
            deliveries.checkDestination(previous, expectedAccount, peerId, hash);
            String previousState = previous.optString("state");
            if ("sent".equals(previousState)) return TdlibDeliveryLedger.result(previous);
            if (!"failed".equals(previousState)) {
                long chatId = privateChat(destination, true).getLong("id");
                observedPeers.add(chatId);
                String temporaryId = previous.optString("temporaryId");
                if (!temporaryId.isEmpty()) {
                    try {
                        JSONObject stored = request(object("getMessage", "chat_id", chatId, "message_id", Long.parseLong(temporaryId)));
                        deliveries.accept(operationKey, stored);
                    } catch (TdError ignored) { }
                }
                return deliveries.awaitReceipt(operationKey, 12000);
            }
        } else if (resumeOnly) return TdlibDeliveryLedger.result(null);
        long chatId = privateChat(destination, true).getLong("id");
        observedPeers.add(chatId);
        JSONObject entry = deliveries.begin(operationKey, expectedAccount, peerId, hash);
        JSONObject content = object("inputMessageText", "text", object("formattedText", "text", text, "entities", new JSONArray()), "clear_draft", false);
        try {
            JSONObject message = request(object("sendMessage", "chat_id", chatId, "input_message_content", content,
                "options", object("messageSendOptions", "sending_id", entry.getInt("sendingId"))));
            deliveries.accept(operationKey, message);
        } catch (TdError error) {
            deliveries.reject(operationKey, error.code);
        }
        return deliveries.awaitReceipt(operationKey, 12000);
    }

    private JSONObject reactionMessage(long chatId, long messageId) throws Exception {
        JSONObject message = request(object("getMessage", "chat_id", chatId, "message_id", messageId));
        if (message.optLong("chat_id") != chatId || message.optLong("id") != messageId ||
            message.optJSONObject("sending_state") != null || message.optJSONObject("scheduling_state") != null)
            throw new IllegalArgumentException("Реакция доступна только для сообщения в этой переписке");
        return message;
    }

    JSONObject reactionOptions(String expectedAccount, String peerId, String messageId) throws Exception {
        requireAccount(expectedAccount);
        long chatId = privateChat(peer(peerId), true).getLong("id"), id = peer(messageId);
        JSONObject message = reactionMessage(chatId, id);
        JSONObject options = request(object("getMessageAvailableReactions", "chat_id", chatId, "message_id", id, "row_size", 7));
        return new JSONObject().put("options", projectReactionOptions(options, projectReactions(message.optJSONObject("interaction_info"))));
    }

    JSONObject setReaction(String expectedAccount, String peerId, String messageId, String emoji, boolean selected) throws Exception {
        requireAccount(expectedAccount);
        if (emoji == null || emoji.trim().isEmpty() || emoji.length() > 64)
            throw new IllegalArgumentException("Выбери обычную реакцию Telegram");
        long chatId = privateChat(peer(peerId), true).getLong("id"), id = peer(messageId);
        JSONObject message = reactionMessage(chatId, id);
        JSONArray reactions = projectReactions(message.optJSONObject("interaction_info"));
        boolean chosen = false;
        for (int i = 0; i < reactions.length(); i++) {
            JSONObject reaction = reactions.getJSONObject(i);
            if ("emoji".equals(reaction.optString("kind")) && emoji.equals(reaction.optString("emoji")) && reaction.optBoolean("chosen")) {
                chosen = true;
                break;
            }
        }
        if (chosen != selected) {
            JSONObject type = object("reactionTypeEmoji", "emoji", emoji);
            if (selected) request(object("addMessageReaction", "chat_id", chatId, "message_id", id, "reaction_type", type, "is_big", false, "update_recent_reactions", true));
            else request(object("removeMessageReaction", "chat_id", chatId, "message_id", id, "reaction_type", type));
            message = reactionMessage(chatId, id);
        }
        return new JSONObject().put("reactions", projectReactions(message.optJSONObject("interaction_info")));
    }

    private JSONObject projectMessage(JSONObject message, long readOutbox) throws Exception {
        JSONObject content = message.optJSONObject("content");
        String type = content == null ? "unknown" : content.optString("@type");
        JSONObject formatted = content == null ? null : content.optJSONObject("messageText".equals(type) ? "text" : "caption");
        String text = formatted == null ? "" : formatted.optString("text");
        JSONObject sending = message.optJSONObject("sending_state");
        String status = sending == null ? "sent" : "messageSendingStateFailed".equals(sending.optString("@type")) ? "failed" : "pending";
        long messageId = message.getLong("id");
        return new JSONObject().put("id", Long.toString(messageId)).put("date", message.optLong("date"))
            .put("outgoing", message.optBoolean("is_outgoing")).put("type", type).put("text", text).put("status", status)
            .put("read", "sent".equals(status) && message.optBoolean("is_outgoing") && messageId <= readOutbox)
            .put("reactions", projectReactions(message.optJSONObject("interaction_info")));
    }
}
