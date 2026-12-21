package io.github.troglobiont.trailclients;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.drinkless.tdlib.JsonClient;
import org.json.JSONObject;
import org.json.JSONArray;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** Loads the packaged JNI binary without a Telegram account or any client data. */
@RunWith(AndroidJUnit4.class)
public class TdlibNativeTest {
    @Test public void projectsReactionsWithoutExposingSenders() throws Exception {
        JSONObject interaction = new JSONObject("{\"reactions\":{\"reactions\":["
            + "{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"👍\"},\"total_count\":2,\"is_chosen\":true,\"recent_sender_ids\":[{\"user_id\":123}]},"
            + "{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"❤️\"},\"total_count\":1,\"is_chosen\":false},"
            + "{\"type\":{\"@type\":\"reactionTypeCustomEmoji\",\"custom_emoji_id\":\"12345\"},\"total_count\":1,\"is_chosen\":false}]}}");
        JSONArray reactions = TdlibSession.projectReactions(interaction);
        assertEquals(3, reactions.length());
        assertEquals("👍", reactions.getJSONObject(0).getString("emoji"));
        assertEquals(2, reactions.getJSONObject(0).getInt("count"));
        assertTrue(reactions.getJSONObject(0).getBoolean("chosen"));
        assertEquals(4, reactions.getJSONObject(0).length());
        assertEquals("❤️", reactions.getJSONObject(1).getString("emoji"));
        assertEquals("custom", reactions.getJSONObject(2).getString("kind"));
        assertEquals(0, TdlibSession.projectReactions(null).length());
    }

    @Test public void reactionPickerOffersOrdinaryAvailableEmojiAndRemoval() throws Exception {
        JSONObject available = new JSONObject("{\"top_reactions\":["
            + "{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"👍\"},\"needs_premium\":false},"
            + "{\"type\":{\"@type\":\"reactionTypePaid\"},\"needs_premium\":false},"
            + "{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"🔥\"},\"needs_premium\":true}],"
            + "\"recent_reactions\":[{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"👍\"}}],"
            + "\"popular_reactions\":[{\"type\":{\"@type\":\"reactionTypeEmoji\",\"emoji\":\"❤️\"}}]}");
        JSONArray current = new JSONArray("[{\"kind\":\"emoji\",\"emoji\":\"😂\",\"chosen\":true}]");
        JSONArray options = TdlibSession.projectReactionOptions(available, current);
        assertEquals(3, options.length());
        assertEquals("😂", options.getJSONObject(0).getString("emoji"));
        assertTrue(options.getJSONObject(0).getBoolean("chosen"));
        assertEquals("👍", options.getJSONObject(1).getString("emoji"));
        assertEquals("❤️", options.getJSONObject(2).getString("emoji"));
    }

    @Test public void exposesOnlyVerifiedRegularUserIdentity() throws Exception {
        JSONObject user = new JSONObject("{\"id\":201,\"first_name\":\"Тест\",\"last_name\":\"Пользователь\",\"usernames\":{\"active_usernames\":[\"test_name\"]},\"phone_number\":\"+12345678900\",\"have_access\":true,\"type\":{\"@type\":\"userTypeRegular\"}}");
        JSONObject contact = TdlibSession.projectRecipient(user, "101");
        assertEquals("201", contact.getString("peerId"));
        assertEquals("Тест Пользователь", contact.getString("displayName"));
        assertEquals("test_name", contact.getString("username"));
        assertEquals(3, contact.length());
        assertTrue(TdlibSession.projectRecipient(user, "201") == null);
        user.put("type", new JSONObject().put("@type", "userTypeBot"));
        assertTrue(TdlibSession.projectRecipient(user, "101") == null);
        user.put("type", new JSONObject().put("@type", "userTypeRegular")).put("have_access", false);
        assertTrue(TdlibSession.projectRecipient(user, "101") == null);
    }

    @Test public void initializesOfficialTdlib() throws Exception {
        JSONObject version = new JSONObject(JsonClient.execute("{\"@type\":\"getOption\",\"name\":\"version\"}"));
        assertEquals("optionValueString", version.getString("@type"));
        assertEquals("1.8.71", version.getString("value"));
        int client = JsonClient.createClientId();
        assertTrue(client > 0);
        JsonClient.send(client, "{\"@type\":\"getAuthorizationState\",\"@extra\":\"native-smoke\"}");
        boolean received = false;
        long deadline = System.nanoTime() + 10_000_000_000L;
        while (System.nanoTime() < deadline) {
            String response = JsonClient.receive(0.5);
            if (response == null) continue;
            JSONObject value = new JSONObject(response);
            if (!"native-smoke".equals(value.optString("@extra"))) continue;
            assertEquals("authorizationStateWaitTdlibParameters", value.getString("@type"));
            received = true;
            break;
        }
        assertTrue("TDLib answered its first request", received);
        JsonClient.send(client, "{\"@type\":\"close\"}");
    }
}
