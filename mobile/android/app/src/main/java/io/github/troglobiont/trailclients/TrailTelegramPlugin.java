package io.github.troglobiont.trailclients;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** Narrow bridge: no raw TDLib API, credentials or Telegram session exported. */
@CapacitorPlugin(name="TrailTelegram")
public class TrailTelegramPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private TdlibSession telegram;
    private interface Operation { JSONObject run() throws Exception; }
    @Override public void load() {
        telegram = TdlibSession.get(getContext());
        telegram.setUpdates(update -> {
            if (getActivity() == null) return;
            getActivity().runOnUiThread(() -> {
                try { notifyListeners("telegramUpdate", JSObject.fromJSONObject(update)); }
                catch (Exception ignored) { }
            });
        });
    }
    @Override protected void handleOnDestroy() {
        telegram.setUpdates(null);
        worker.shutdown();
        super.handleOnDestroy();
    }
    private void work(PluginCall call, Operation op) {
        worker.execute(() -> {
            try { call.resolve(JSObject.fromJSONObject(op.run())); }
            catch (LinkageError e) { call.reject("Для прямого Telegram нужен новый установщик Android"); }
            catch (Exception e) { call.reject(e.getMessage()==null ? "Операция Telegram не выполнена" : e.getMessage()); }
        });
    }
    @PluginMethod public void status(PluginCall call) { work(call, () -> telegram.status()); }
    @PluginMethod public void configure(PluginCall call) { work(call, () -> { telegram.configure(call.getString("apiId", ""), call.getString("apiHash", "")); return telegram.status(); }); }
    @PluginMethod public void authenticate(PluginCall call) { work(call, () -> { telegram.authenticate(call.getString("step", ""), call.getString("value", "")); return telegram.status(); }); }
    @PluginMethod public void logout(PluginCall call) { work(call, () -> { telegram.logout(); return new JSONObject().put("ok", true); }); }
    @PluginMethod public void summaries(PluginCall call) { work(call, () -> telegram.summaries(call.getString("accountPeerId", ""), call.getData().optJSONArray("peers") == null ? new JSONArray() : call.getData().getJSONArray("peers"))); }
    @PluginMethod public void history(PluginCall call) { work(call, () -> telegram.history(call.getString("accountPeerId", ""), call.getString("peerId", ""), call.getString("before", ""))); }
    @PluginMethod public void sendText(PluginCall call) { work(call, () -> telegram.sendText(call.getString("accountPeerId", ""), call.getString("peerId", ""), call.getString("text", ""))); }
    @PluginMethod public void searchRecipients(PluginCall call) { work(call, () -> telegram.searchRecipients(call.getString("accountPeerId", ""), call.getString("query", ""))); }
    @PluginMethod public void verifyRecipient(PluginCall call) { work(call, () -> telegram.verifyRecipient(call.getString("accountPeerId", ""), call.getString("peerId", ""))); }
    @PluginMethod public void sendConfirmed(PluginCall call) { work(call, () -> telegram.sendConfirmed(call.getString("accountPeerId", ""), call.getString("peerId", ""), call.getString("text", ""), call.getString("operationKey", ""), Boolean.TRUE.equals(call.getBoolean("resumeOnly", false)))); }
    @PluginMethod public void reactionOptions(PluginCall call) { work(call, () -> telegram.reactionOptions(call.getString("accountPeerId", ""), call.getString("peerId", ""), call.getString("messageId", ""))); }
    @PluginMethod public void setReaction(PluginCall call) { work(call, () -> telegram.setReaction(call.getString("accountPeerId", ""), call.getString("peerId", ""), call.getString("messageId", ""), call.getString("emoji", ""), Boolean.TRUE.equals(call.getBoolean("selected", false)))); }
    @PluginMethod public void closeChat(PluginCall call) { work(call, () -> { telegram.closeChat(); return new JSONObject().put("ok", true); }); }
}
