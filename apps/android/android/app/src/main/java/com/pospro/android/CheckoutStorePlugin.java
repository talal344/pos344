package com.pospro.android;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "PosCheckoutStore")
public class CheckoutStorePlugin extends Plugin {
    private static final int MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
    private static final int READ_CHUNK_BYTES = 256 * 1024;
    private static final String TABLE = "checkout_snapshots";
    private static final String UUID_PATTERN = "(?i)[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    private Store store;

    @Override
    public void load() {
        store = new Store(getContext());
    }

    private static String scope(PluginCall call) throws JSONException {
        String key = call.getString("key");
        if (key == null || key.length() > 4096) throw new JSONException("Invalid scope");
        JSONArray parts = new JSONArray(key);
        if (parts.length() != 3 || !parts.getString(1).matches(UUID_PATTERN) || !parts.getString(2).matches(UUID_PATTERN)) {
            throw new JSONException("Invalid scope");
        }
        Uri api = Uri.parse(parts.getString(0));
        if (!"https".equals(api.getScheme()) || api.getHost() == null || api.getUserInfo() != null ||
                api.getQuery() != null || api.getFragment() != null) {
            throw new JSONException("Invalid API origin");
        }
        return key;
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            String key = scope(call);
            SQLiteDatabase db = store.getWritableDatabase();
            JSObject result = new JSObject().put("revision", 0).put("snapshot", JSONObject.NULL);
            db.beginTransactionNonExclusive();
            try {
                int length = 0;
                try (Cursor row = db.rawQuery("SELECT revision, length(snapshot) FROM checkout_snapshots WHERE scope_key = ?",
                        new String[]{ key })) {
                    if (row.moveToFirst()) {
                        result.put("revision", row.getInt(0));
                        length = row.getInt(1);
                    }
                }
                if (length > 0) {
                    if (length > MAX_SNAPSHOT_BYTES) throw new IllegalStateException("Invalid snapshot size");
                    ByteArrayOutputStream snapshot = new ByteArrayOutputStream(length);
                    for (int offset = 1; offset <= length; offset += READ_CHUNK_BYTES) {
                        try (Cursor row = db.rawQuery("SELECT substr(snapshot, ?, ?) FROM checkout_snapshots WHERE scope_key = ?",
                                new String[]{ String.valueOf(offset), String.valueOf(READ_CHUNK_BYTES), key })) {
                            if (!row.moveToFirst()) throw new IllegalStateException("Missing checkout snapshot");
                            byte[] bytes = row.getBlob(0);
                            snapshot.write(bytes, 0, bytes.length);
                        }
                    }
                    if (snapshot.size() != length) throw new IllegalStateException("Incomplete checkout snapshot");
                    result.put("snapshot", new String(snapshot.toByteArray(), StandardCharsets.UTF_8));
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            call.resolve(result);
        } catch (JSONException | RuntimeException ex) {
            call.reject("Could not read the Android checkout queue.");
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        try {
            String key = scope(call);
            Integer expected = call.getInt("expectedRevision");
            String serialized = call.getString("snapshot");
            if (expected == null || expected < 0 || expected == Integer.MAX_VALUE || serialized == null ||
                    serialized.length() > MAX_SNAPSHOT_BYTES) throw new JSONException("Invalid checkout snapshot");
            JSONObject snapshot = new JSONObject(serialized);
            snapshot.getJSONArray("entries");
            snapshot.getJSONArray("receipts");
            byte[] bytes = serialized.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_SNAPSHOT_BYTES) throw new JSONException("Invalid snapshot size");

            SQLiteDatabase db = store.getWritableDatabase();
            ContentValues values = new ContentValues();
            values.put("revision", expected + 1);
            values.put("snapshot", bytes);
            boolean saved;
            if (expected == 0) {
                values.put("scope_key", key);
                saved = db.insertWithOnConflict(TABLE, null, values, SQLiteDatabase.CONFLICT_IGNORE) != -1;
            } else {
                saved = db.update(TABLE, values, "scope_key = ? AND revision = ?", new String[]{ key, expected.toString() }) == 1;
            }
            call.resolve(new JSObject().put("saved", saved));
        } catch (JSONException | RuntimeException ex) {
            call.reject("Could not save the Android checkout queue.");
        }
    }

    private static final class Store extends SQLiteOpenHelper {
        Store(Context context) {
            super(context, "pos-checkout.sqlite", null, 1);
            setWriteAheadLoggingEnabled(true);
        }

        @Override
        public void onConfigure(SQLiteDatabase db) {
            db.execSQL("PRAGMA synchronous=FULL");
        }

        @Override
        public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE checkout_snapshots (scope_key TEXT PRIMARY KEY NOT NULL, " +
                    "revision INTEGER NOT NULL CHECK (revision > 0), snapshot BLOB NOT NULL)");
        }

        @Override
        public void onUpgrade(SQLiteDatabase db, int from, int to) {
            throw new IllegalStateException("Unsupported Android checkout database version");
        }
    }
}
