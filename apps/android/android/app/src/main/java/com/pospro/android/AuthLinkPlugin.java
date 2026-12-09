package com.pospro.android;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

@CapacitorPlugin(name = "PosAuthLink")
public class AuthLinkPlugin extends Plugin {
    private final AtomicReference<String> pending = new AtomicReference<>();

    @Override
    public void load() {
        accept(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        accept(intent);
    }

    private void accept(Intent intent) {
        Uri url = intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) ? intent.getData() : null;
        String host = getContext().getString(R.string.pos_auth_callback_host);
        if (url == null || "auth.pos-pro.android.invalid".equals(host) || !"https".equals(url.getScheme()) ||
            !host.equals(url.getEncodedAuthority()) || !"/auth/android".equals(url.getEncodedPath()) ||
            url.getFragment() != null || url.toString().length() > 4096) {
            return;
        }
        pending.set(url.toString());
        notifyListeners("available", new JSObject());
    }

    @PluginMethod
    public void take(PluginCall call) {
        String url = pending.getAndSet(null);
        call.resolve(new JSObject().put("url", url == null ? JSONObject.NULL : url));
    }
}
