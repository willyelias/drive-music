package com.drivemusic.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Base64;

public class MediaPlaybackService extends Service {

    public static final String CHANNEL_ID = "drive_music_playback_channel";
    public static final int NOTIFICATION_ID = 1001;

    public static final String ACTION_UPDATE = "com.drivemusic.app.action.UPDATE";
    public static final String ACTION_PREV = "com.drivemusic.app.action.PREV";
    public static final String ACTION_TOGGLE = "com.drivemusic.app.action.TOGGLE";
    public static final String ACTION_NEXT = "com.drivemusic.app.action.NEXT";
    public static final String ACTION_CLOSE = "com.drivemusic.app.action.CLOSE";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ALBUM = "album";
    public static final String EXTRA_IS_PLAYING = "isPlaying";
    public static final String EXTRA_POSITION = "position";
    public static final String EXTRA_DURATION = "duration";
    public static final String EXTRA_SPEED = "speed";
    public static final String EXTRA_ARTWORK_B64 = "artworkB64";

    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;

    private String currentTitle = "Drive Music";
    private String currentArtist = "Google Drive";
    private String currentAlbum = "Drive Music";
    private boolean isPlaying = false;
    private long positionMs = 0L;
    private long durationMs = 0L;
    private float speed = 1.0f;
    private String lastArtworkHash = "";
    private Bitmap currentArtwork = null;
    private Bitmap defaultArtwork = null;

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            MainActivity.dispatchMediaCommand("pause", 0);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        createNotificationChannel();
        defaultArtwork = renderLauncherBitmap();

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DriveMusic::PlaybackWakeLock");
            wakeLock.setReferenceCounted(false);
        }

        mediaSession = new MediaSession(this, "DriveMusicSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                MainActivity.dispatchMediaCommand("play", 0);
            }

            @Override
            public void onPause() {
                MainActivity.dispatchMediaCommand("pause", 0);
            }

            @Override
            public void onSkipToPrevious() {
                MainActivity.dispatchMediaCommand("prev", 0);
            }

            @Override
            public void onSkipToNext() {
                MainActivity.dispatchMediaCommand("next", 0);
            }

            @Override
            public void onSeekTo(long pos) {
                MainActivity.dispatchMediaCommand("seek", pos);
            }

            @Override
            public void onStop() {
                handleClose();
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        switch (action) {
            case ACTION_PREV:
                MainActivity.dispatchMediaCommand("prev", 0);
                break;
            case ACTION_TOGGLE:
                MainActivity.dispatchMediaCommand("toggle", 0);
                break;
            case ACTION_NEXT:
                MainActivity.dispatchMediaCommand("next", 0);
                break;
            case ACTION_CLOSE:
                handleClose();
                return START_NOT_STICKY;
            case ACTION_UPDATE:
                handleUpdateIntent(intent);
                break;
        }
        return START_NOT_STICKY;
    }

    private void handleUpdateIntent(Intent intent) {
        String title = intent.getStringExtra(EXTRA_TITLE);
        String artist = intent.getStringExtra(EXTRA_ARTIST);
        String album = intent.getStringExtra(EXTRA_ALBUM);
        if (title != null && !title.isEmpty()) currentTitle = title;
        if (artist != null) currentArtist = artist;
        if (album != null) currentAlbum = album;

        isPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
        positionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION, 0L));
        durationMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION, 0L));
        speed = intent.getFloatExtra(EXTRA_SPEED, 1.0f);

        String artworkB64 = intent.getStringExtra(EXTRA_ARTWORK_B64);
        if (artworkB64 != null) {
            updateArtworkBitmap(artworkB64);
        }

        if (isPlaying) {
            requestAudioFocus();
            acquireWakeLock();
        } else {
            releaseWakeLock();
        }

        updateMediaSessionState();
        Notification notification = buildNotification();

        if (isPlaying) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } else {
            // Permite pausar mantendo o card visível na barra de notificações (como Deezer/Spotify)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_DETACH);
            } else {
                stopForeground(false);
            }
            if (notificationManager != null) {
                notificationManager.notify(NOTIFICATION_ID, notification);
            }
        }
    }

    private void handleClose() {
        MainActivity.dispatchMediaCommand("close", 0);
        abandonAudioFocus();
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        if (notificationManager != null) {
            notificationManager.cancel(NOTIFICATION_ID);
        }
        stopSelf();
    }

    private static final int MAX_ARTWORK_B64_CHARS = 262_144;
    private static final int MAX_ARTWORK_DIM_PX = 1024;

    private void updateArtworkBitmap(String artworkB64) {
        if (artworkB64.isEmpty() || artworkB64.length() > MAX_ARTWORK_B64_CHARS) {
            lastArtworkHash = "";
            currentArtwork = null;
            return;
        }
        String hash = String.valueOf(artworkB64.hashCode()) + "_" + artworkB64.length();
        if (hash.equals(lastArtworkHash)) return;
        lastArtworkHash = hash;

        try {
            String raw = artworkB64;
            int commaIdx = raw.indexOf(',');
            if (commaIdx >= 0) raw = raw.substring(commaIdx + 1);
            byte[] bytes = Base64.decode(raw, Base64.DEFAULT);

            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0
                    || bounds.outWidth > MAX_ARTWORK_DIM_PX
                    || bounds.outHeight > MAX_ARTWORK_DIM_PX) {
                currentArtwork = null;
                return;
            }

            Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (decoded != null) {
                currentArtwork = decoded;
            }
        } catch (Exception ignored) {
            currentArtwork = null;
        }
    }

    private void updateMediaSessionState() {
        if (mediaSession == null) return;
        mediaSession.setActive(true);

        Bitmap art = currentArtwork != null ? currentArtwork : defaultArtwork;
        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        if (art != null) {
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        }
        mediaSession.setMetadata(metaBuilder.build());

        long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_SEEK_TO
                | PlaybackState.ACTION_STOP;

        int stateCode = isPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        PlaybackState state = new PlaybackState.Builder()
                .setActions(actions)
                .setState(stateCode, positionMs, isPlaying ? speed : 0f)
                .build();
        mediaSession.setPlaybackState(state);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this,
                0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent prevPi = servicePendingIntent(ACTION_PREV, 1);
        PendingIntent togglePi = servicePendingIntent(ACTION_TOGGLE, 2);
        PendingIntent nextPi = servicePendingIntent(ACTION_NEXT, 3);
        PendingIntent closePi = servicePendingIntent(ACTION_CLOSE, 4);

        Notification.Action prevAction = new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_prev),
                "Anterior",
                prevPi
        ).build();

        Notification.Action playPauseAction = new Notification.Action.Builder(
                Icon.createWithResource(this, isPlaying ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play),
                isPlaying ? "Pausar" : "Tocar",
                togglePi
        ).build();

        Notification.Action nextAction = new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_next),
                "Próxima",
                nextPi
        ).build();

        Notification.Action closeAction = new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_notif_close),
                "Fechar",
                closePi
        ).build();

        Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);

        Bitmap largeIcon = currentArtwork != null ? currentArtwork : defaultArtwork;

        Notification.Builder builder = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notif_small)
                .setContentTitle(currentTitle)
                .setContentText(currentArtist)
                .setSubText(currentAlbum)
                .setLargeIcon(largeIcon)
                .setContentIntent(contentIntent)
                .setDeleteIntent(closePi)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(isPlaying)
                .setOnlyAlertOnce(true)
                .addAction(prevAction)
                .addAction(playPauseAction)
                .addAction(nextAction)
                .addAction(closeAction)
                .setStyle(mediaStyle);

        return builder.build();
    }

    private PendingIntent servicePendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, MediaPlaybackService.class);
        intent.setAction(action);
        return PendingIntent.getService(
                this,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notificationManager != null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Reprodução de Música",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Controles de áudio do Drive Music na barra de notificações");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            notificationManager.createNotificationChannel(channel);
        }
    }

    private Bitmap renderLauncherBitmap() {
        try {
            Drawable drawable = getPackageManager().getApplicationIcon(getPackageName());
            int size = 256;
            Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bmp);
            drawable.setBounds(0, 0, size, size);
            drawable.draw(canvas);
            return bmp;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (focusRequest == null) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(focusListener)
                        .build();
            }
            audioManager.requestAudioFocus(focusRequest);
        }
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
            audioManager.abandonAudioFocusRequest(focusRequest);
        }
    }

    private void acquireWakeLock() {
        if (wakeLock != null && !wakeLock.isHeld()) {
            // Máximo 4 horas por sessão contínua como proteção de bateria
            wakeLock.acquire(4L * 60L * 60L * 1000L);
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Quando o app é fechado nos recentes, encerra notificação se pausado
        if (!isPlaying) {
            handleClose();
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        abandonAudioFocus();
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
