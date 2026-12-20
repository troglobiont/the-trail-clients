package io.github.troglobiont.trailclients;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class TdlibDeliveryLedgerTest {
    private SharedPreferences storage() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences prefs = context.getSharedPreferences("tdlib-delivery-test-" + java.util.UUID.randomUUID(), Context.MODE_PRIVATE);
        prefs.edit().clear().commit();
        return prefs;
    }

    private JSONObject pending(long id, int sendingId) throws Exception {
        return new JSONObject().put("id", id).put("chat_id", 201).put("date", 100)
            .put("sending_state",new JSONObject().put("@type","messageSendingStatePending").put("sending_id", sendingId));
    }

    private JSONObject delivered(long id) throws Exception {
        return new JSONObject().put("id", id).put("chat_id", 201).put("date", 1700000000L);
    }

    @Test public void pendingReceiptIsRecoveredAfterRestartWithoutResending() throws Exception {
        SharedPreferences storage = storage();
        String hash = TdlibDeliveryLedger.fingerprint("Test message"), key = "message-test-1";
        TdlibDeliveryLedger ledger = new TdlibDeliveryLedger(storage);
        JSONObject entry = ledger.begin(key,"101","201",hash);
        ledger.observeNew("101",pending(101,entry.getInt("sendingId")));
        assertEquals("unknown", ledger.awaitReceipt(key,0).getString("delivery"));
        TdlibDeliveryLedger afterRestart = new TdlibDeliveryLedger(storage);
        assertEquals(entry.getInt("sendingId"), afterRestart.begin(key,"101","201",hash).getInt("sendingId"));
        afterRestart.observeTerminal("101",101,delivered(1048576),null);
        JSONObject result = new TdlibDeliveryLedger(storage).awaitReceipt(key,0);
        assertEquals("sent",result.getString("delivery"));
        assertEquals("1048576",result.getString("messageId"));
        assertEquals("2023-11-14T22:13:20.000Z",result.getString("sentAt"));
        assertEquals("unknown",TdlibDeliveryLedger.result(null).getString("delivery"));
    }

    @Test public void confirmationArrivingBeforeSendResponseIsNotLost() throws Exception {
        TdlibDeliveryLedger ledger = new TdlibDeliveryLedger(storage());
        String key = "message-test-2", hash = TdlibDeliveryLedger.fingerprint("Test message");
        JSONObject entry = ledger.begin(key,"101","201",hash);
        ledger.observeTerminal("101",101,delivered(1048576),null);
        ledger.accept(key,pending(101,entry.getInt("sendingId")));
        assertEquals("sent",ledger.awaitReceipt(key,0).getString("delivery"));
        try {ledger.begin(key,"101","202",hash);fail("Recipient change must be rejected");}
        catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("другому")); }
    }

    @Test public void onlyDefinitiveFailureCanStartNewSend() throws Exception {
        TdlibDeliveryLedger ledger = new TdlibDeliveryLedger(storage());
        String key = "message-test-3", hash = TdlibDeliveryLedger.fingerprint("Test message");
        JSONObject first = ledger.begin(key,"101","201",hash);
        ledger.reject(key,429);
        assertEquals("not-sent",ledger.awaitReceipt(key,0).getString("delivery"));
        JSONObject retry = ledger.begin(key,"101","201",hash);
        assertEquals("starting",retry.getString("state"));
        assertEquals("starting",ledger.begin(key,"101","201",hash).getString("state"));
    }
}
