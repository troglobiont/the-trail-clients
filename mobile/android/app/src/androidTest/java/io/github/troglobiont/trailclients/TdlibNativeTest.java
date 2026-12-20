package io.github.troglobiont.trailclients;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.drinkless.tdlib.JsonClient;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** Loads the packaged JNI binary without a Telegram account or any client data. */
@RunWith(AndroidJUnit4.class)
public class TdlibNativeTest {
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
