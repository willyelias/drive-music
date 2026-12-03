package com.drivemusic.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

public class MainActivity extends Activity {

    private static final String APP_HOST = "dashing-treacle-c15e25.netlify.app";
    private static final String APP_URL = "https://" + APP_HOST + "/";
    private static final String LOCAL_AUDIO_PREFIX = "/__local_audio__/";
    private static final String DEVICE_AUDIO_PREFIX = "/__device_audio__/";
    private static final String APP_CSP = "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https://www.googleapis.com https://accounts.google.com; media-src 'self' blob: https://www.googleapis.com; img-src 'self' data: blob: https://*.googleusercontent.com; frame-src https://accounts.google.com; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self';";
    private static final long MAX_LOCAL_AUDIO_BYTES = 150L * 1024L * 1024L;
    private static final int MAX_ARTWORK_B64_CHARS = 262_144;
    private static final int MAX_METADATA_TEXT_LEN = 200;
    private static final int REQ_POST_NOTIFICATIONS = 4001;
    private static final int REQ_READ_AUDIO = 4002;

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private static class LocalAudioEntry {
        final File file;
        final String mimeType;

        LocalAudioEntry(File file, String mimeType) {
            this.file = file;
            this.mimeType = mimeType;
        }
    }

    private final ConcurrentHashMap<String, LocalAudioEntry> localAudioMap = new ConcurrentHashMap<>();
    private volatile String pendingLocalTrackJson = null;
    private volatile boolean pageLoaded = false;
    private volatile boolean mainFrameOnTrustedOrigin = false;
    private volatile boolean isCurrentlyPlaying = false;

    private FrameLayout rootContainer;
    private WebView mainWebView;
    private WebView popupWebView;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(Color.parseColor("#09090b"));

        mainWebView = new WebView(this);
        mainWebView.setBackgroundColor(Color.parseColor("#09090b"));
        configureWebViewSettings(mainWebView.getSettings());

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(mainWebView, true);

        mainWebView.addJavascriptInterface(new DriveMusicNativeBridge(), "DriveMusicNative");
        mainWebView.setWebViewClient(new LocalAssetWebViewClient());
        mainWebView.setWebChromeClient(new PopupWebChromeClient());

        rootContainer.addView(mainWebView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        setContentView(rootContainer);
        configureSystemBars();
        applySystemBarInsets(rootContainer);
        requestNotificationPermissionIfNeeded();

        activeInstance = new WeakReference<>(this);
        handleIncomingIntent(getIntent());
        mainWebView.loadUrl(APP_URL);
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIFICATIONS);
            }
        }
    }

    private String getDeviceAudioPermissionName() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return Manifest.permission.READ_MEDIA_AUDIO;
        }
        return Manifest.permission.READ_EXTERNAL_STORAGE;
    }

    private boolean isDeviceAudioPermissionGranted() {
        return checkSelfPermission(getDeviceAudioPermissionName()) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_READ_AUDIO && mainWebView != null) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            mainWebView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('drivemusic:device-permission', { detail: { granted: " + granted + " } }));",
                    null
            );
        }
    }

    private String queryDeviceAudioJson() {
        if (!isDeviceAudioPermissionGranted()) {
            return "[]";
        }
        JSONArray results = new JSONArray();
        Uri collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
        String[] projection = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? new String[]{
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.DISPLAY_NAME,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.DURATION,
                        MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.MIME_TYPE,
                        MediaStore.Audio.Media.BUCKET_DISPLAY_NAME,
                        MediaStore.Audio.Media.DATE_ADDED
                }
                : new String[]{
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.DISPLAY_NAME,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.DURATION,
                        MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.MIME_TYPE,
                        MediaStore.Audio.Media.DATE_ADDED
                };

        String selection = "(" + MediaStore.Audio.Media.IS_MUSIC + " != 0 OR " + MediaStore.Audio.Media.DURATION + " >= 10000) AND " + MediaStore.Audio.Media.SIZE + " > 0";
        String sortOrder = MediaStore.Audio.Media.TITLE + " ASC";

        try (Cursor cursor = getContentResolver().query(collection, projection, selection, null, sortOrder)) {
            if (cursor != null) {
                int idCol = cursor.getColumnIndex(MediaStore.Audio.Media._ID);
                int nameCol = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME);
                int titleCol = cursor.getColumnIndex(MediaStore.Audio.Media.TITLE);
                int artistCol = cursor.getColumnIndex(MediaStore.Audio.Media.ARTIST);
                int albumCol = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM);
                int durCol = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION);
                int sizeCol = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE);
                int mimeCol = cursor.getColumnIndex(MediaStore.Audio.Media.MIME_TYPE);
                int bucketCol = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? cursor.getColumnIndex(MediaStore.Audio.Media.BUCKET_DISPLAY_NAME)
                        : -1;
                int dateCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_ADDED);

                int count = 0;
                while (cursor.moveToNext() && count < 1500) {
                    long mediaId = idCol >= 0 ? cursor.getLong(idCol) : -1L;
                    if (mediaId < 0) continue;

                    String displayName = (nameCol >= 0 && !cursor.isNull(nameCol)) ? cursor.getString(nameCol) : ("Audio_" + mediaId + ".mp3");
                    String title = (titleCol >= 0 && !cursor.isNull(titleCol)) ? cursor.getString(titleCol) : "";
                    String artist = (artistCol >= 0 && !cursor.isNull(artistCol)) ? cursor.getString(artistCol) : "";
                    if ("<unknown>".equalsIgnoreCase(artist)) artist = "";
                    String album = (albumCol >= 0 && !cursor.isNull(albumCol)) ? cursor.getString(albumCol) : "";
                    if ("<unknown>".equalsIgnoreCase(album)) album = "";
                    long durationMs = (durCol >= 0 && !cursor.isNull(durCol)) ? cursor.getLong(durCol) : 0L;
                    long size = (sizeCol >= 0 && !cursor.isNull(sizeCol)) ? cursor.getLong(sizeCol) : 0L;
                    String mime = (mimeCol >= 0 && !cursor.isNull(mimeCol)) ? cursor.getString(mimeCol) : "audio/mpeg";
                    String bucket = (bucketCol >= 0 && !cursor.isNull(bucketCol)) ? cursor.getString(bucketCol) : "Armazenamento";
                    long dateAdded = (dateCol >= 0 && !cursor.isNull(dateCol)) ? cursor.getLong(dateCol) : 0L;

                    JSONObject item = new JSONObject();
                    item.put("id", "device_" + mediaId);
                    item.put("name", displayName);
                    item.put("title", title);
                    item.put("artist", artist);
                    item.put("album", album);
                    item.put("durationMs", durationMs);
                    item.put("size", size);
                    item.put("mimeType", (mime != null && !mime.isEmpty()) ? mime : "audio/mpeg");
                    item.put("folderName", (bucket != null && !bucket.isEmpty()) ? bucket : "Armazenamento");
                    item.put("dateAdded", dateAdded);
                    item.put("localUrl", DEVICE_AUDIO_PREFIX + mediaId);
                    results.put(item);
                    count++;
                }
            }
        } catch (Exception ignored) {
        }
        return results.toString();
    }

    public static void dispatchMediaCommand(String action, long value) {
        MainActivity activity = activeInstance.get();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        if (!"play".equals(action) && !"pause".equals(action) && !"toggle".equals(action)
                && !"prev".equals(action) && !"next".equals(action)
                && !"seek".equals(action) && !"close".equals(action)) {
            return;
        }
        activity.runOnUiThread(() -> {
            if (activity.mainWebView != null) {
                activity.mainWebView.evaluateJavascript(
                        "if (window.__driveMusicMediaAction) window.__driveMusicMediaAction('" + action + "', " + value + ");",
                        null
                );
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri audioUri = null;

        if (Intent.ACTION_VIEW.equals(action)) {
            audioUri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                audioUri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                @SuppressWarnings("deprecation")
                Uri legacyUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                audioUri = legacyUri;
            }
        }

        if (audioUri == null) return;

        final Uri targetUri = audioUri;
        final String intentMime = intent.getType();

        new Thread(() -> {
            String json = ingestLocalAudio(targetUri, intentMime);
            if (json == null) return;
            pendingLocalTrackJson = json;
            if (pageLoaded) {
                runOnUiThread(() -> {
                    if (mainWebView != null) {
                        mainWebView.evaluateJavascript(
                                "window.dispatchEvent(new Event('drivemusic:local-audio'));",
                                null
                        );
                    }
                });
            }
        }).start();
    }

    private boolean isSafeExternalAudioUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("content".equalsIgnoreCase(scheme)) {
            String authority = uri.getAuthority();
            if (authority == null || authority.trim().isEmpty()) return false;
            // Bloqueia tentativas de leitura de providers internos do próprio app
            if (authority.startsWith(getPackageName())) return false;
            return true;
        }
        if ("file".equalsIgnoreCase(scheme)) {
            String rawPath = uri.getPath();
            if (rawPath == null || rawPath.trim().isEmpty()) return false;
            try {
                String canonical = new File(rawPath).getCanonicalPath();
                String appDataDir = new File(getApplicationInfo().dataDir).getCanonicalPath();
                String filesDir = getFilesDir().getCanonicalPath();
                String cacheDir = getCacheDir().getCanonicalPath();
                if (canonical.startsWith(appDataDir)
                        || canonical.startsWith(filesDir)
                        || canonical.startsWith(cacheDir)
                        || canonical.startsWith("/data/")
                        || canonical.startsWith("/proc/")
                        || canonical.startsWith("/sys/")
                        || canonical.startsWith("/etc/")
                        || canonical.startsWith("/dev/")) {
                    return false;
                }
                return true;
            } catch (IOException e) {
                return false;
            }
        }
        return false;
    }

    private String ingestLocalAudio(Uri uri, String intentMime) {
        if (!isSafeExternalAudioUri(uri)) {
            return null;
        }
        String displayName = "Áudio recebido.mp3";
        long size = 0L;

        try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    String n = cursor.getString(nameIdx);
                    if (n != null && !n.trim().isEmpty()) displayName = n.trim();
                }
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    size = cursor.getLong(sizeIdx);
                }
            }
        } catch (Exception ignored) {
            String lastSeg = uri.getLastPathSegment();
            if (lastSeg != null && !lastSeg.trim().isEmpty()) {
                displayName = lastSeg.trim();
            }
        }

        String mimeType = resolveAudioMimeType(uri, intentMime, displayName);

        File cacheDir = new File(getCacheDir(), "shared_audio");
        if (!cacheDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            cacheDir.mkdirs();
        }
        cleanupOldCacheFiles(cacheDir);

        String token = UUID.randomUUID().toString().replace("-", "");
        File outFile = new File(cacheDir, token + ".bin");

        long copied = 0L;
        try (InputStream in = getContentResolver().openInputStream(uri);
             FileOutputStream out = new FileOutputStream(outFile)) {
            if (in == null) return null;
            byte[] buffer = new byte[32768];
            int read;
            while ((read = in.read(buffer)) != -1) {
                copied += read;
                if (copied > MAX_LOCAL_AUDIO_BYTES) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                    return null;
                }
                out.write(buffer, 0, read);
            }
            out.flush();
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            return null;
        }

        if (size <= 0L) size = copied;
        localAudioMap.put(token, new LocalAudioEntry(outFile, mimeType));

        try {
            JSONObject obj = new JSONObject();
            obj.put("id", "local_" + token);
            obj.put("name", displayName);
            obj.put("mimeType", mimeType);
            obj.put("size", size);
            obj.put("localUrl", LOCAL_AUDIO_PREFIX + token);
            obj.put("folderName", "Áudio do aparelho");
            return obj.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private void cleanupOldCacheFiles(File cacheDir) {
        File[] files = cacheDir.listFiles();
        if (files == null || files.length < 2) return;
        java.util.Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        for (int i = 2; i < files.length; i++) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
        }
    }

    private void purgeSharedAudioCache() {
        localAudioMap.clear();
        File cacheDir = new File(getCacheDir(), "shared_audio");
        File[] files = cacheDir.listFiles();
        if (files != null) {
            for (File f : files) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private String resolveAudioMimeType(Uri uri, String intentMime, String displayName) {
        String detected = getContentResolver().getType(uri);
        String candidate = (detected != null && !detected.isEmpty()) ? detected : intentMime;
        if (candidate != null) {
            int semi = candidate.indexOf(';');
            if (semi > 0) candidate = candidate.substring(0, semi).trim();
            if (candidate.startsWith("audio/") && !candidate.equals("audio/*")) {
                return candidate;
            }
            if ("application/ogg".equalsIgnoreCase(candidate) || "application/x-ogg".equalsIgnoreCase(candidate)) {
                return "audio/ogg";
            }
        }

        String lower = displayName.toLowerCase();
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".aac")) return "audio/aac";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".webm")) return "audio/webm";
        return "audio/mpeg";
    }

    private static String clampMetadataText(String value, String fallback) {
        if (value == null || value.trim().isEmpty()) return fallback;
        String trimmed = value.trim();
        return trimmed.length() > MAX_METADATA_TEXT_LEN
                ? trimmed.substring(0, MAX_METADATA_TEXT_LEN)
                : trimmed;
    }

    private class DriveMusicNativeBridge {
        @JavascriptInterface
        public String consumePendingLocalTrack() {
            if (!mainFrameOnTrustedOrigin) return "";
            String json = pendingLocalTrackJson;
            pendingLocalTrackJson = null;
            return json != null ? json : "";
        }

        @JavascriptInterface
        public boolean hasDeviceAudioPermission() {
            if (!mainFrameOnTrustedOrigin) return false;
            return isDeviceAudioPermissionGranted();
        }

        @JavascriptInterface
        public void requestDeviceAudioPermission() {
            if (!mainFrameOnTrustedOrigin) return;
            runOnUiThread(() -> {
                if (!isDeviceAudioPermissionGranted()) {
                    requestPermissions(new String[]{getDeviceAudioPermissionName()}, REQ_READ_AUDIO);
                } else if (mainWebView != null) {
                    mainWebView.evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('drivemusic:device-permission', { detail: { granted: true } }));",
                            null
                    );
                }
            });
        }

        @JavascriptInterface
        public String listDeviceAudio() {
            if (!mainFrameOnTrustedOrigin) return "[]";
            return queryDeviceAudioJson();
        }

        @JavascriptInterface
        public void updateMediaState(
                String title,
                String artist,
                String album,
                boolean isPlaying,
                double positionSec,
                double durationSec,
                double speed,
                String artworkBase64
        ) {
            if (!mainFrameOnTrustedOrigin) return;
            isCurrentlyPlaying = isPlaying;
            Intent svc = new Intent(MainActivity.this, MediaPlaybackService.class);
            svc.setAction(MediaPlaybackService.ACTION_UPDATE);
            svc.putExtra(MediaPlaybackService.EXTRA_TITLE, clampMetadataText(title, "Drive Music"));
            svc.putExtra(MediaPlaybackService.EXTRA_ARTIST, clampMetadataText(artist, "Google Drive"));
            svc.putExtra(MediaPlaybackService.EXTRA_ALBUM, clampMetadataText(album, "Drive Music"));
            svc.putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);
            svc.putExtra(MediaPlaybackService.EXTRA_POSITION, Math.max(0L, Math.round(positionSec * 1000.0)));
            svc.putExtra(MediaPlaybackService.EXTRA_DURATION, Math.max(0L, Math.round(durationSec * 1000.0)));
            svc.putExtra(MediaPlaybackService.EXTRA_SPEED, (float) Math.max(0.5, Math.min(2.0, speed)));
            if (artworkBase64 != null && artworkBase64.length() <= MAX_ARTWORK_B64_CHARS) {
                svc.putExtra(MediaPlaybackService.EXTRA_ARTWORK_B64, artworkBase64);
            }

            try {
                if (isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc);
                } else {
                    startService(svc);
                }
            } catch (Exception ignored) {
                // Evita crash caso sistema restrinja FGS em transição de ciclo de vida
            }
        }

        @JavascriptInterface
        public void stopMediaService() {
            if (!mainFrameOnTrustedOrigin) return;
            isCurrentlyPlaying = false;
            Intent svc = new Intent(MainActivity.this, MediaPlaybackService.class);
            svc.setAction(MediaPlaybackService.ACTION_CLOSE);
            try {
                startService(svc);
            } catch (Exception ignored) {
            }
        }
    }

    private void configureSystemBars() {
        Window window = getWindow();
        if (window == null) return;
        window.setStatusBarColor(Color.parseColor("#09090b"));
        window.setNavigationBarColor(Color.parseColor("#09090b"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && window.getDecorView() != null) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
                controller.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        }
    }

    private void applySystemBarInsets(View view) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            view.setOnApplyWindowInsetsListener((v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(WindowInsets.Type.systemBars());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebViewSettings(WebSettings settings) {
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    }

    private boolean isTrustedAppUrl(Uri uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && APP_HOST.equalsIgnoreCase(uri.getHost());
    }

    private boolean isAllowedOAuthPopupUrl(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lower = host.toLowerCase();
        return APP_HOST.equals(lower)
                || "accounts.google.com".equals(lower)
                || "accounts.youtube.com".equals(lower)
                || lower.endsWith(".google.com")
                || lower.endsWith(".gstatic.com")
                || lower.endsWith(".googleusercontent.com");
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request != null ? request.getUrl() : null;
            // Bloqueia navegação do frame principal para origens fora do app
            return !isTrustedAppUrl(uri);
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            super.onPageStarted(view, url, favicon);
            mainFrameOnTrustedOrigin = url != null && url.startsWith(APP_URL);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            mainFrameOnTrustedOrigin = url != null && url.startsWith(APP_URL);
            pageLoaded = mainFrameOnTrustedOrigin;
            if (mainFrameOnTrustedOrigin && pendingLocalTrackJson != null) {
                view.evaluateJavascript(
                        "window.dispatchEvent(new Event('drivemusic:local-audio'));",
                        null
                );
            }
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isTrustedAppUrl(uri)) {
                String path = uri.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) {
                    path = "/index.html";
                }

                // Serve áudios da biblioteca local do celular (MediaStore) somente para a origem confiável
                if (path.startsWith(DEVICE_AUDIO_PREFIX)) {
                    String idStr = path.substring(DEVICE_AUDIO_PREFIX.length());
                    if (mainFrameOnTrustedOrigin && idStr.matches("^[0-9]+$") && isDeviceAudioPermissionGranted()) {
                        try {
                            long mediaId = Long.parseLong(idStr);
                            Uri audioUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, mediaId);
                            String mimeType = getContentResolver().getType(audioUri);
                            if (mimeType == null || mimeType.isEmpty()) mimeType = "audio/mpeg";
                            InputStream input = getContentResolver().openInputStream(audioUri);
                            if (input != null) {
                                Map<String, String> headers = new HashMap<>();
                                headers.put("Cache-Control", "no-store");
                                headers.put("X-Content-Type-Options", "nosniff");
                                return new WebResourceResponse(mimeType, null, 200, "OK", headers, input);
                            }
                        } catch (Exception ignored) {
                            return null;
                        }
                    }
                    return null;
                }

                // Serve áudio compartilhado do WhatsApp / aparelho somente para a origem confiável
                if (path.startsWith(LOCAL_AUDIO_PREFIX)) {
                    String token = path.substring(LOCAL_AUDIO_PREFIX.length());
                    if (mainFrameOnTrustedOrigin && token.matches("^[a-fA-F0-9]+$")) {
                        LocalAudioEntry entry = localAudioMap.get(token);
                        if (entry != null && entry.file.exists()) {
                            try {
                                FileInputStream fis = new FileInputStream(entry.file);
                                Map<String, String> headers = new HashMap<>();
                                headers.put("Cache-Control", "no-store");
                                headers.put("X-Content-Type-Options", "nosniff");
                                headers.put("Content-Length", String.valueOf(entry.file.length()));
                                return new WebResourceResponse(entry.mimeType, null, 200, "OK", headers, fis);
                            } catch (IOException ignored) {
                                return null;
                            }
                        }
                    }
                    return null;
                }

                // Evita path traversal fora de assets/www
                if (path.contains("..") || path.contains("\\")) {
                    return null;
                }
                String assetPath = "www" + path;
                try {
                    InputStream input = getAssets().open(assetPath);
                    String mimeType = guessMimeType(assetPath);
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-cache");
                    headers.put("X-Content-Type-Options", "nosniff");
                    headers.put("Referrer-Policy", "strict-origin-when-cross-origin");
                    if ("text/html".equals(mimeType)) {
                        headers.put("Content-Security-Policy", APP_CSP);
                    }
                    return new WebResourceResponse(mimeType, "UTF-8", 200, "OK", headers, input);
                } catch (IOException ignored) {
                    // Fallback para rede caso algum asset não exista localmente
                }
            }
            return super.shouldInterceptRequest(view, request);
        }
    }

    private class PopupWebChromeClient extends WebChromeClient {
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            if (!mainFrameOnTrustedOrigin) return false;
            closePopupWebView();

            popupWebView = new WebView(MainActivity.this);
            popupWebView.setBackgroundColor(Color.parseColor("#09090b"));
            configureWebViewSettings(popupWebView.getSettings());
            CookieManager.getInstance().setAcceptThirdPartyCookies(popupWebView, true);

            popupWebView.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    Uri target = request != null ? request.getUrl() : null;
                    return !isAllowedOAuthPopupUrl(target);
                }
            });
            popupWebView.setWebChromeClient(new WebChromeClient() {
                @Override
                public void onCloseWindow(WebView window) {
                    closePopupWebView();
                }
            });

            rootContainer.addView(popupWebView, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
            ));

            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(popupWebView);
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public void onCloseWindow(WebView window) {
            closePopupWebView();
        }
    }

    private void closePopupWebView() {
        if (popupWebView != null) {
            rootContainer.removeView(popupWebView);
            popupWebView.stopLoading();
            popupWebView.destroy();
            popupWebView = null;
        }
    }

    private String guessMimeType(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        return "application/octet-stream";
    }

    @Override
    public void onBackPressed() {
        if (popupWebView != null) {
            if (popupWebView.canGoBack()) {
                popupWebView.goBack();
            } else {
                closePopupWebView();
            }
            return;
        }
        if (mainWebView != null && mainWebView.canGoBack()) {
            mainWebView.goBack();
            return;
        }
        // Mantém a música tocando em segundo plano ao voltar para o WhatsApp ou outro app
        if (isCurrentlyPlaying) {
            moveTaskToBack(true);
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<>(this);
        if (mainWebView != null) {
            mainWebView.resumeTimers();
        }
    }

    @Override
    protected void onDestroy() {
        purgeSharedAudioCache();
        Intent svc = new Intent(this, MediaPlaybackService.class);
        svc.setAction(MediaPlaybackService.ACTION_CLOSE);
        try {
            startService(svc);
        } catch (Exception ignored) {
        }
        closePopupWebView();
        if (mainWebView != null) {
            rootContainer.removeView(mainWebView);
            mainWebView.destroy();
            mainWebView = null;
        }
        super.onDestroy();
    }
}
