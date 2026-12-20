package com.fazk.uploader;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {

    private static final String TAG = "FazkUploader";
    private static final String APP_HOST = "fazk.local";
    private static final String START_URL = "https://" + APP_HOST + "/index.html";
    private static final String ASSET_ROOT = "www/";
    private static final String DOWNLOAD_SUBDIR = "Fazk Uploader";
    private static final String DEFAULT_NAME = "@fazk_xd_0000001.mp4";
    private static final int REQ_FILE = 4201;
    private static final int REQ_STORAGE = 4202;
    private static final String BG = "#05070b";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String lastLoadedUrl;

    private final Object saveLock = new Object();
    private SaveSession saveSession;
    private String pendingSaveName;
    private String pendingSaveMime;

    private static final class SaveSession {
        OutputStream out;
        Uri uri;
        File file;
        boolean mediaStore;
        String mime;
        long bytes;
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.parseColor(BG));
        getWindow().setNavigationBarColor(Color.parseColor(BG));

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor(BG));
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(Color.parseColor(BG));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        root.addView(webView);
        setContentView(root);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setLoadsImagesAutomatically(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                s.setForceDark(WebSettings.FORCE_DARK_OFF);
            } catch (Throwable ignored) {
            }
        }

        webView.addJavascriptInterface(new Bridge(), "AndroidApp");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                if (u != null && APP_HOST.equalsIgnoreCase(u.getHost())) {
                    return serveAsset(u.getPath());
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            @SuppressWarnings("deprecation")
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                Uri u = Uri.parse(url);
                if (u != null && APP_HOST.equalsIgnoreCase(u.getHost())) {
                    return serveAsset(u.getPath());
                }
                return super.shouldInterceptRequest(view, url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                return u == null || !APP_HOST.equalsIgnoreCase(u.getHost());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri u = Uri.parse(url);
                return u == null || !APP_HOST.equalsIgnoreCase(u.getHost());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                lastLoadedUrl = url;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                Uri u = request != null ? request.getUrl() : null;
                if (request != null && request.isForMainFrame()
                        && u != null && APP_HOST.equalsIgnoreCase(u.getHost())) {
                    showLoadErrorPage();
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (Build.VERSION.SDK_INT < 23 && failingUrl != null
                        && failingUrl.startsWith("https://" + APP_HOST)) {
                    showLoadErrorPage();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                if (msg != null) {
                    Log.d(TAG, msg.message() + " @" + msg.lineNumber());
                }
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                return handleFileChooser(callback, params);
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        synchronized (saveLock) {
            abortSaveLocked();
        }
        if (filePathCallback != null) {
            try {
                filePathCallback.onReceiveValue(null);
            } catch (Throwable ignored) {
            }
            filePathCallback = null;
        }
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("AndroidApp");
                webView.stopLoading();
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }

    /* ---------- local asset server (https://fazk.local/...) ---------- */

    private WebResourceResponse serveAsset(String path) {
        String clean = path == null ? "/" : path;
        if (clean.startsWith("/")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "index.html";
        if (clean.contains("..") || clean.contains("\\") || clean.indexOf('\0') >= 0) {
            return notFound();
        }

        String ext = MimeTypeMap.getFileExtensionFromUrl(clean);
        String mime = ext.isEmpty() ? null
                : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.US));
        if ("webmanifest".equalsIgnoreCase(ext)) mime = "application/manifest+json";
        if ("wasm".equalsIgnoreCase(ext)) mime = "application/wasm";
        if ("js".equalsIgnoreCase(ext) || "mjs".equalsIgnoreCase(ext)) mime = "application/javascript";
        if ("css".equalsIgnoreCase(ext)) mime = "text/css";
        if ("html".equalsIgnoreCase(ext)) mime = "text/html";
        if ("json".equalsIgnoreCase(ext)) mime = "application/json";
        if ("png".equalsIgnoreCase(ext)) mime = "image/png";
        if ("svg".equalsIgnoreCase(ext)) mime = "image/svg+xml";
        if (mime == null) mime = "application/octet-stream";

        boolean textual = mime.startsWith("text/") || mime.contains("javascript")
                || mime.contains("json") || mime.contains("xml");
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        headers.put("X-Content-Type-Options", "nosniff");

        try {
            InputStream in = getAssets().open(ASSET_ROOT + clean);
            return new WebResourceResponse(mime, textual ? "utf-8" : null,
                    200, "OK", headers, in);
        } catch (Exception e) {
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                headers, new ByteArrayInputStream(new byte[0]));
    }

    private void showLoadErrorPage() {
        if (webView == null) return;
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>html,body{height:100%;margin:0;background:#05070b;color:#f5f9fc;"
                + "font-family:-apple-system,Roboto,Arial,sans-serif;display:flex;align-items:center;"
                + "justify-content:center;text-align:center}.b{padding:28px;max-width:340px}"
                + "h1{font-size:22px;margin:0 0 8px}p{color:rgba(226,238,245,.62);margin:0 0 22px;"
                + "font-size:14px;line-height:1.5}a{display:inline-block;background:linear-gradient(135deg,#52f5ea,#9b8cff);"
                + "color:#031211;text-decoration:none;padding:14px 30px;border-radius:999px;font-weight:800}"
                + "</style></head><body><div class='b'><h1>Couldn't open the app shell</h1>"
                + "<p>The local app files could not be loaded. Tap retry.</p>"
                + "<a href='" + START_URL + "'>Retry</a></div></body></html>";
        webView.loadDataWithBaseURL(START_URL, html, "text/html", "utf-8", null);
    }

    /* ---------- file picker ---------- */

    private boolean handleFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (filePathCallback != null) {
            try {
                filePathCallback.onReceiveValue(null);
            } catch (Throwable ignored) {
            }
            filePathCallback = null;
        }
        filePathCallback = callback;

        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

        try {
            startActivityForResult(Intent.createChooser(intent, "Choose a video"), REQ_FILE);
            return true;
        } catch (Throwable t) {
            filePathCallback = null;
            if (callback != null) callback.onReceiveValue(null);
            Toast.makeText(this, "No file picker is available.", Toast.LENGTH_SHORT).show();
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            ValueCallback<Uri[]> callback = filePathCallback;
            filePathCallback = null;
            if (callback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    ArrayList<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < count; i++) {
                        Uri uri = data.getClipData().getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                    if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            callback.onReceiveValue(results);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode != REQ_STORAGE) {
            super.onRequestPermissionsResult(requestCode, permissions, grantResults);
            return;
        }
        boolean granted = grantResults != null && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        pendingSaveName = null;
        pendingSaveMime = null;
        if (granted) {
            Toast.makeText(this, "Storage access granted. Tap Download again.", Toast.LENGTH_SHORT).show();
        } else {
            Toast.makeText(this, "Storage permission is needed to save the file.", Toast.LENGTH_LONG).show();
        }
    }

    /* ---------- saving the patched file ---------- */

    private static String sanitizeName(String raw) {
        String n = raw == null ? "" : raw.trim();
        n = n.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
        if (n.isEmpty() || ".".equals(n) || "..".equals(n)) n = DEFAULT_NAME;
        if (n.length() > 120) n = n.substring(0, 120);
        if (!n.toLowerCase(Locale.US).endsWith(".mp4")) n = n + ".mp4";
        return n;
    }

    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        if (!file.exists()) return file;
        String base = name;
        String ext = ".mp4";
        int dot = name.lastIndexOf('.');
        if (dot > 0) {
            base = name.substring(0, dot);
            ext = name.substring(dot);
        }
        for (int i = 1; i < 10000; i++) {
            File candidate = new File(dir, base + " (" + i + ")" + ext);
            if (!candidate.exists()) return candidate;
        }
        return file;
    }

    private String startSaveSession(String name, String mime) {
        synchronized (saveLock) {
            abortSaveLocked();
            String safeName = sanitizeName(name);
            String safeMime = (mime == null || mime.isEmpty()) ? "video/mp4" : mime;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_SUBDIR);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    Uri uri = resolver.insert(collection, values);
                    if (uri == null) return "error";

                    OutputStream out;
                    try {
                        out = resolver.openOutputStream(uri, "w");
                    } catch (Exception e) {
                        out = null;
                    }
                    if (out == null) {
                        try {
                            resolver.delete(uri, null, null);
                        } catch (Throwable ignored) {
                        }
                        return "error";
                    }

                    SaveSession session = new SaveSession();
                    session.out = out;
                    session.uri = uri;
                    session.mediaStore = true;
                    session.mime = safeMime;
                    saveSession = session;
                    return "ok";
                } catch (Throwable t) {
                    Log.e(TAG, "startSaveSession failed", t);
                    return "error";
                }
            }

            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                pendingSaveName = safeName;
                pendingSaveMime = safeMime;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                                REQ_STORAGE);
                    }
                });
                return "permission";
            }

            try {
                File dir = new File(Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_SUBDIR);
                if (!dir.exists() && !dir.mkdirs()) return "error";
                File file = uniqueFile(dir, safeName);
                OutputStream out = new FileOutputStream(file);
                SaveSession session = new SaveSession();
                session.out = out;
                session.file = file;
                session.mediaStore = false;
                session.mime = safeMime;
                saveSession = session;
                return "ok";
            } catch (Throwable t) {
                Log.e(TAG, "startSaveSession legacy failed", t);
                return "error";
            }
        }
    }

    private String writeSaveChunk(String base64) {
        if (base64 == null) return "error";
        synchronized (saveLock) {
            SaveSession session = saveSession;
            if (session == null || session.out == null) return "error";
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                session.out.write(data);
                session.bytes += data.length;
                return "ok";
            } catch (Throwable t) {
                Log.e(TAG, "writeSaveChunk failed", t);
                return "error";
            }
        }
    }

    private String finishSaveSession() {
        synchronized (saveLock) {
            SaveSession session = saveSession;
            if (session == null) return "error";
            saveSession = null;

            boolean ok = true;
            try {
                session.out.flush();
            } catch (Throwable t) {
                ok = false;
            }
            try {
                session.out.close();
            } catch (Throwable t) {
                ok = false;
            }

            if (session.mediaStore) {
                if (ok) {
                    try {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                        getContentResolver().update(session.uri, values, null, null);
                    } catch (Throwable t) {
                        Log.e(TAG, "finishSaveSession update failed", t);
                        ok = false;
                    }
                }
                if (!ok) {
                    try {
                        getContentResolver().delete(session.uri, null, null);
                    } catch (Throwable ignored) {
                    }
                }
                return ok ? "ok" : "error";
            }

            if (!ok && session.file != null) {
                try {
                    if (session.file.exists()) session.file.delete();
                } catch (Throwable ignored) {
                }
                return "error";
            }
            if (session.file != null) {
                try {
                    MediaScannerConnection.scanFile(this,
                            new String[]{session.file.getAbsolutePath()},
                            new String[]{session.mime}, null);
                } catch (Throwable ignored) {
                }
            }
            return "ok";
        }
    }

    private void abortSaveLocked() {
        SaveSession session = saveSession;
        saveSession = null;
        if (session == null) return;
        try {
            if (session.out != null) session.out.close();
        } catch (Throwable ignored) {
        }
        if (session.mediaStore && session.uri != null) {
            try {
                getContentResolver().delete(session.uri, null, null);
            } catch (Throwable ignored) {
            }
        } else if (session.file != null) {
            try {
                if (session.file.exists()) session.file.delete();
            } catch (Throwable ignored) {
            }
        }
    }

    /* ---------- JS bridge ---------- */

    private class Bridge {
        @JavascriptInterface
        public String saveStart(String name, String mime) {
            return startSaveSession(name, mime);
        }

        @JavascriptInterface
        public String saveChunk(String base64) {
            return writeSaveChunk(base64);
        }

        @JavascriptInterface
        public String saveFinish() {
            return finishSaveSession();
        }

        @JavascriptInterface
        public String saveAbort() {
            synchronized (saveLock) {
                abortSaveLocked();
            }
            return "ok";
        }

        @JavascriptInterface
        public void toast(String message) {
            if (message == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }
    }
}
