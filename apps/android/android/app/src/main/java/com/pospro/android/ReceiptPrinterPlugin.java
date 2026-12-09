package com.pospro.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

@CapacitorPlugin(name = "PosReceiptPrinter", permissions = {
    @Permission(alias = "connect", strings = { Manifest.permission.BLUETOOTH_CONNECT })
})
public class ReceiptPrinterPlugin extends Plugin {
    private static final UUID SERIAL_PORT = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
    private static final int BAND_HEIGHT = 96;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor();
    private final AtomicReference<BluetoothSocket> printing = new AtomicReference<>();

    @PluginMethod
    public void paired(PluginCall call) {
        if (!hasPermission()) {
            requestPermissionForAlias("connect", call, "connectResult");
            return;
        }
        listDevices(call);
    }

    @PermissionCallback
    private void connectResult(PluginCall call) {
        if (call != null) listDevices(call);
    }

    private boolean hasPermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || getPermissionState("connect") == PermissionState.GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager manager = getContext().getSystemService(BluetoothManager.class);
        return manager == null ? null : manager.getAdapter();
    }

    @SuppressLint("MissingPermission")
    private void listDevices(PluginCall call) {
        if (!hasPermission()) {
            call.reject("Allow Nearby devices access to find paired printers.");
            return;
        }
        try {
            BluetoothAdapter adapter = adapter();
            if (adapter == null || !adapter.isEnabled()) {
                call.reject("Turn on Bluetooth and pair the printer in Android settings.");
                return;
            }
            JSArray devices = new JSArray();
            for (BluetoothDevice device : adapter.getBondedDevices()) {
                if (device.getType() == BluetoothDevice.DEVICE_TYPE_LE) continue;
                String name = device.getName();
                devices.put(new JSObject().put("name", name == null || name.trim().isEmpty() ? "Paired device" : name)
                    .put("address", device.getAddress()));
            }
            call.resolve(new JSObject().put("devices", devices));
        } catch (SecurityException denied) {
            call.reject("Allow Nearby devices access to find paired printers.");
        }
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void print(PluginCall call) {
        String address = call.getString("address");
        String text = call.getString("text");
        Integer paper = call.getInt("paper");
        if (address == null || !BluetoothAdapter.checkBluetoothAddress(address) || text == null || text.trim().isEmpty() ||
            text.length() > 24_000 || paper == null || (paper != 58 && paper != 80)) {
            call.reject("Choose a paired printer and a supported paper width.");
            return;
        }
        if (!hasPermission()) {
            call.reject("Allow Nearby devices access to use the printer.");
            return;
        }
        try {
            BluetoothAdapter adapter = adapter();
            if (adapter == null || !adapter.isEnabled()) {
                call.reject("Turn on Bluetooth to use the printer.");
                return;
            }
            BluetoothDevice device = adapter.getRemoteDevice(address);
            if (device.getBondState() != BluetoothDevice.BOND_BONDED || device.getType() == BluetoothDevice.DEVICE_TYPE_LE) {
                call.reject("Pair a Bluetooth Classic receipt printer in Android settings.");
                return;
            }
            BluetoothSocket socket = device.createRfcommSocketToServiceRecord(SERIAL_PORT);
            if (!printing.compareAndSet(null, socket)) {
                close(socket);
                call.reject("A receipt is already being sent.");
                return;
            }
            worker.execute(() -> send(call, socket, text, paper == 58 ? 384 : 576));
        } catch (IOException | SecurityException failure) {
            call.reject("Could not open the paired printer. Check Bluetooth and printer power.");
        }
    }

    @SuppressLint("MissingPermission")
    private void send(PluginCall call, BluetoothSocket socket, String text, int width) {
        ScheduledFuture<?> timeout = deadlines.schedule(() -> close(socket), 20, TimeUnit.SECONDS);
        try (BluetoothSocket connection = socket) {
            connection.connect();
            writeReceipt(connection.getOutputStream(), text, width);
            call.resolve();
        } catch (IOException | RuntimeException failure) {
            call.reject("Could not send the complete receipt. Check the printer output before retrying.");
        } finally {
            timeout.cancel(false);
            printing.compareAndSet(socket, null);
        }
    }

    private static void writeReceipt(OutputStream output, String text, int width) throws IOException {
        String printable = text.replaceAll("[\\p{Cc}&&[^\\n]]", "");
        TextPaint paint = new TextPaint(TextPaint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.BLACK);
        paint.setTextSize(21);
        paint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.NORMAL));
        int margin = 12;
        StaticLayout layout = StaticLayout.Builder.obtain(printable, 0, printable.length(), paint, width - 2 * margin)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL).build();
        int stride = width / 8;
        Bitmap bitmap = Bitmap.createBitmap(width, BAND_HEIGHT, Bitmap.Config.ARGB_8888);
        try {
            Canvas canvas = new Canvas(bitmap);
            int[] pixels = new int[width * BAND_HEIGHT];
            byte[] raster = new byte[stride * BAND_HEIGHT];
            output.write(new byte[] { 0x1B, 0x40 });
            for (int top = 0; top < layout.getHeight(); top += BAND_HEIGHT) {
                int height = Math.min(BAND_HEIGHT, layout.getHeight() - top);
                bitmap.eraseColor(Color.WHITE);
                canvas.save();
                canvas.translate(margin, -top);
                layout.draw(canvas);
                canvas.restore();
                bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
                for (int i = 0; i < stride * height; i++) {
                    int bits = 0;
                    for (int bit = 0; bit < 8; bit++) {
                        if (Color.red(pixels[i * 8 + bit]) < 160) bits |= 0x80 >> bit;
                    }
                    raster[i] = (byte) bits;
                }
                output.write(new byte[] { 0x1D, 0x76, 0x30, 0, (byte) stride, 0, (byte) height, 0 });
                output.write(raster, 0, stride * height);
            }
            output.write(new byte[] { 10, 10, 10 });
            output.flush();
        } finally {
            bitmap.recycle();
        }
    }

    private static void close(BluetoothSocket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (IOException ignored) { }
    }

    @Override
    protected void handleOnDestroy() {
        close(printing.getAndSet(null));
        deadlines.shutdownNow();
        worker.shutdownNow();
    }
}
