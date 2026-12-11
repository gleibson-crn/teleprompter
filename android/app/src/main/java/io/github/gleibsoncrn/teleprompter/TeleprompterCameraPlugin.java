package io.github.gleibsoncrn.teleprompter;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.display.DisplayManager;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.AudioRecordingConfiguration;
import android.media.audiofx.AudioEffect;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Range;
import android.util.Size;
import android.view.Display;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.DynamicRange;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.core.Preview;
import androidx.camera.core.ZoomState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.annotation.OptIn;
import androidx.camera.video.AudioSpec;
import androidx.camera.video.ExperimentalAudioApi;
import androidx.camera.video.ExperimentalPersistentRecording;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.FileOutputOptions;
import androidx.camera.video.PendingRecording;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.lifecycle.LifecycleOwner;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import com.getcapacitor.JSArray;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Câmera e gravação NATIVAS (CameraX) para o Teleprompter.
 *
 * O preview (PreviewView) fica ATRÁS da WebView, que fica transparente enquanto a câmera
 * está aberta: o texto do teleprompter (web) aparece por cima. A gravação usa o codificador
 * de vídeo por hardware do aparelho (MediaCodec), que o Chrome não libera em vários
 * aparelhos MediaTek — era a causa dos ~4 fps no PWA.
 *
 * O arquivo gravado NÃO é espelhado (padrão do VideoCapture), mesmo com o preview frontal
 * espelhado — decisão do dono.
 */
@CapacitorPlugin(
    name = "TeleprompterCamera",
    permissions = {
        @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class TeleprompterCameraPlugin extends Plugin {

    private static final String REC_PREFIX = "teleprompter-";

    // ---------- Disparador Bluetooth (bastão de selfie) ----------
    private static TeleprompterCameraPlugin instance;
    /** Liga junto com o keepAwake: só enquanto o teleprompter está aberto (fora dele o volume funciona normal). */
    private static volatile boolean remoteKeys = false;

    static boolean handleRemoteKey(KeyEvent e) {
        if (!remoteKeys || instance == null) return false;
        String key;
        switch (e.getKeyCode()) {
            case KeyEvent.KEYCODE_VOLUME_UP: key = "volumeUp"; break;
            case KeyEvent.KEYCODE_VOLUME_DOWN: key = "volumeDown"; break;
            case KeyEvent.KEYCODE_CAMERA: key = "camera"; break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK: key = "playPause"; break;
            default: return false;
        }
        // Consome descida e subida (senão o sistema muda o volume); dispara só na 1ª descida.
        if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
            JSObject ev = new JSObject();
            ev.put("key", key);
            instance.notifyListeners("remoteKey", ev);
        }
        return true;
    }

    private PreviewView previewView;
    private ProcessCameraProvider provider;
    private Camera camera;
    private Preview preview;
    private VideoCapture<Recorder> videoCapture;
    private Recording recording;
    private File recFile;
    private PluginCall stopCall;
    private int activeFps = 30;
    private DisplayManager.DisplayListener displayListener;

    // Vertical inteligente (etapa 2): detecção de rosto + caminho do recorte + export 9:16.
    private ImageAnalysis analysis;
    private ExecutorService analysisExec;
    private Reframer reframer;
    private String curFacing = "user";
    private final VerticalExporter exporter = new VerticalExporter();
    private File exportOut;
    private File lastRecFile;
    private List<Reframer.Point> lastPath;
    private int lastW;
    private int lastH;

    // Tratamento de voz (etapa 3): pós-gravação, cópia tratada ao lado do original.
    private final VerticalExporter voiceExporter = new VerticalExporter();
    private File voiceOut;
    private JSObject recMic; // microfone que gravou (lido logo após o início da gravação)
    // Fonte do áudio da câmera: MIC (o Android leva para a lapela USB/fone quando conectado)
    // ou CAMCORDER (padrão do CameraX: o Android usa o microfone do CELULAR mesmo com USB ligado).
    private boolean micSource = true;

    @Override
    public void load() {
        instance = this;
        getActivity().runOnUiThread(() -> {
            WebView wv = getBridge().getWebView();
            ViewGroup parent = (ViewGroup) wv.getParent();
            previewView = new PreviewView(getContext());
            previewView.setImplementationMode(PreviewView.ImplementationMode.PERFORMANCE);
            previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
            previewView.setVisibility(View.GONE);
            parent.addView(previewView, 0, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        });
        // Gravações antigas: quem limpa é cleanupRecordings (a página diz qual gravação ainda espera ação).
        //noinspection ResultOfMethodCallIgnored
        updateFile().delete(); // APK de uma atualização já instalada (ou abandonada)
    }

    // ---------------------------------------------------------------- preview

    @PluginMethod
    public void startPreview(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            call.reject("Permissão de câmera negada.", "PERMISSION");
            return;
        }
        final String facing = call.getString("facing", "user");
        final int quality = call.getInt("quality", 1080);
        final int fps = call.getInt("fps", 30);
        final boolean vertical = Boolean.TRUE.equals(call.getBoolean("vertical", false));
        final boolean follow = !Boolean.FALSE.equals(call.getBoolean("follow", true));
        micSource = !"interno".equals(call.getString("mic", "auto"));
        final Context ctx = getContext();
        final ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(ctx);
        future.addListener(() -> {
            try {
                provider = future.get();
                setupReframer(vertical);
                if (reframer != null) reframer.setFollow(follow);
                bind(facing, quality, fps);
                showPreview(true);
                JSObject info = cameraInfo();
                info.put("follow", analysis != null);
                call.resolve(info);
            } catch (Exception e) {
                call.reject("Não foi possível abrir a câmera: " + e.getMessage(), "CAMERA", e);
            }
        }, ContextCompat.getMainExecutor(ctx));
    }

    /** Liga Preview + VideoCapture. 60 fps só se o aparelho suportar; senão cai para 30. */
    private void bind(String facing, int quality, int fps) {
        CameraSelector selector = selectorFor(facing);
        curFacing = facing;
        int target = fps;
        if (target > 30) {
            bindWith(selector, quality, 30);
            if (!supportsFps(target)) target = 30;
        }
        try {
            bindWith(selector, quality, target);
        } catch (IllegalArgumentException e) {
            if (target == 30) throw e;
            target = 30;
            bindWith(selector, quality, target);
        }
        activeFps = target;
    }

    private static CameraSelector selectorFor(String facing) {
        return "environment".equals(facing) ? CameraSelector.DEFAULT_BACK_CAMERA : CameraSelector.DEFAULT_FRONT_CAMERA;
    }

    /**
     * Troca frontal ⇄ traseira SEM encerrar a gravação: a gravação é persistente
     * (asPersistentRecording) e o MESMO VideoCapture é religado na outra câmera. O app só
     * oferece com a gravação pausada (a troca leva ~1 s; pausado, esse intervalo não entra no vídeo).
     * Resolução e fps continuam os do início da gravação.
     */
    @PluginMethod
    public void switchCamera(PluginCall call) {
        final String facing = call.getString("facing", "user");
        getActivity().runOnUiThread(() -> {
            if (provider == null || videoCapture == null || preview == null) { call.reject("Câmera fechada."); return; }
            LifecycleOwner owner = (LifecycleOwner) getActivity();
            String old = curFacing;
            try {
                bindUseCases(owner, selectorFor(facing));
                curFacing = facing;
                if (reframer != null) reframer.setEnabled(isLandscape());
                JSObject info = cameraInfo();
                info.put("follow", analysis != null);
                info.put("facing", facing);
                call.resolve(info);
            } catch (Exception e) {
                // Não deu (ex.: o aparelho não abre a outra câmera nesse modo): volta para a anterior.
                try { bindUseCases(owner, selectorFor(old)); } catch (Exception ignored) { }
                call.reject("Não foi possível trocar de câmera: " + e.getMessage(), "CAMERA", e);
            }
        });
    }

    /** Religa os casos de uso JÁ criados (a gravação persistente segue no mesmo VideoCapture). */
    private void bindUseCases(LifecycleOwner owner, CameraSelector selector) {
        provider.unbindAll();
        if (analysis != null) {
            try {
                camera = provider.bindToLifecycle(owner, selector, preview, videoCapture, analysis);
                return;
            } catch (IllegalArgumentException e) {
                provider.unbindAll();
                analysis = null; // essa câmera não aguenta os 3 fluxos: segue gravando sem seguir o rosto
            }
        }
        camera = provider.bindToLifecycle(owner, selector, preview, videoCapture);
    }

    @SuppressLint("RestrictedApi") // Recorder.Builder.setAudioSource: única forma de tirar o CameraX do CAMCORDER
    @OptIn(markerClass = ExperimentalAudioApi.class)
    private void bindWith(CameraSelector selector, int quality, int fps) {
        provider.unbindAll();
        int rotation = displayRotation();
        Range<Integer> range = new Range<>(fps, fps);
        Quality q = quality >= 1080 ? Quality.FHD : Quality.HD;
        Recorder recorder = new Recorder.Builder()
            .setQualitySelector(QualitySelector.from(q, FallbackStrategy.lowerQualityOrHigherThan(Quality.SD)))
            // MIC: com lapela USB‑C/fone com fio conectado, o Android grava DELES; sem, usa o do celular.
            .setAudioSource(micSource ? AudioSpec.SOURCE_MIC : AudioSpec.SOURCE_CAMCORDER)
            .build();
        videoCapture = new VideoCapture.Builder<>(recorder)
            .setTargetFrameRate(range)
            .setTargetRotation(rotation)
            .build();
        preview = new Preview.Builder()
            .setTargetFrameRate(range)
            .setTargetRotation(rotation)
            .build();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());
        LifecycleOwner owner = (LifecycleOwner) getActivity();
        if (reframer != null) {
            // Quadros pequenos (16:9, mesmo campo de visão do vídeo) só para achar o rosto.
            analysis = new ImageAnalysis.Builder()
                .setResolutionSelector(new ResolutionSelector.Builder()
                    .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
                    .setResolutionStrategy(new ResolutionStrategy(new Size(640, 360),
                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                    .build())
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
                .setTargetRotation(rotation)
                .build();
            analysis.setAnalyzer(analysisExec, reframer);
            try {
                camera = provider.bindToLifecycle(owner, selector, preview, videoCapture, analysis);
                return;
            } catch (IllegalArgumentException e) {
                // Aparelho não aguenta os 3 fluxos juntos: grava sem seguir (recorte no centro).
                provider.unbindAll();
                analysis = null;
            }
        }
        camera = provider.bindToLifecycle(owner, selector, preview, videoCapture);
    }

    /** Liga/desliga o detector de rosto conforme o Vertical inteligente. */
    private void setupReframer(boolean vertical) {
        analysis = null;
        if (!vertical) {
            if (reframer != null) reframer.close();
            reframer = null;
            return;
        }
        if (analysisExec == null) analysisExec = Executors.newSingleThreadExecutor();
        if (reframer == null) {
            reframer = new Reframer((c, faces) -> {
                JSObject ev = new JSObject();
                ev.put("c", c);
                ev.put("faces", faces);
                notifyListeners("reframe", ev);
            });
        }
        reframer.setEnabled(isLandscape());
    }

    /** Celular deitado (rotação 90/270): só aí o vertical é um recorte do quadro. */
    private boolean isLandscape() {
        int r = displayRotation();
        return r == android.view.Surface.ROTATION_90 || r == android.view.Surface.ROTATION_270;
    }

    private boolean supportsFps(int fps) {
        if (camera == null) return false;
        Set<Range<Integer>> ranges = camera.getCameraInfo().getSupportedFrameRateRanges();
        for (Range<Integer> r : ranges) {
            if (r.getLower() <= fps && r.getUpper() >= fps) return true;
        }
        return false;
    }

    private JSObject cameraInfo() {
        JSObject r = new JSObject();
        ZoomState z = camera.getCameraInfo().getZoomState().getValue();
        r.put("zoomMin", z != null ? z.getMinZoomRatio() : 1f);
        r.put("zoomMax", z != null ? z.getMaxZoomRatio() : 1f);
        r.put("zoom", z != null ? z.getZoomRatio() : 1f);
        r.put("fps", activeFps);
        r.put("fps60", supportsFps(60));
        // Maior resolução de GRAVAÇÃO desta câmera (a frontal de muitos aparelhos para em 720p).
        int maxH = 0;
        try {
            for (Quality q : Recorder.getVideoCapabilities(camera.getCameraInfo()).getSupportedQualities(DynamicRange.SDR)) {
                int h = q == Quality.UHD ? 2160 : q == Quality.FHD ? 1080 : q == Quality.HD ? 720 : q == Quality.SD ? 480 : 0;
                if (h > maxH) maxH = h;
            }
        } catch (Exception ignored) { }
        r.put("maxHeight", maxH);
        return r;
    }

    @PluginMethod
    public void stopPreview(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recording != null) recording.stop();
            if (provider != null) provider.unbindAll();
            camera = null;
            preview = null;
            videoCapture = null;
            analysis = null;
            showPreview(false);
            call.resolve();
        });
    }

    private void showPreview(boolean on) {
        WebView wv = getBridge().getWebView();
        // Transparente só com a câmera aberta (o resto do app tem fundo próprio).
        wv.setBackgroundColor(on ? Color.TRANSPARENT : Color.parseColor("#0b0d12"));
        previewView.setVisibility(on ? View.VISIBLE : View.GONE);
        DisplayManager dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        if (on && displayListener == null) {
            displayListener = new DisplayManager.DisplayListener() {
                @Override public void onDisplayAdded(int id) {}
                @Override public void onDisplayRemoved(int id) {}
                @Override public void onDisplayChanged(int id) {
                    int rot = displayRotation();
                    if (preview != null) preview.setTargetRotation(rot);
                    if (recording == null) {
                        if (analysis != null) analysis.setTargetRotation(rot);
                        if (reframer != null) reframer.setEnabled(isLandscape());
                    }
                    // Durante a gravação a orientação do arquivo fica a do início.
                    if (videoCapture != null && recording == null) videoCapture.setTargetRotation(rot);
                }
            };
            dm.registerDisplayListener(displayListener, null);
        } else if (!on && displayListener != null) {
            dm.unregisterDisplayListener(displayListener);
            displayListener = null;
        }
    }

    private int displayRotation() {
        DisplayManager dm = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        Display d = dm.getDisplay(Display.DEFAULT_DISPLAY);
        return d != null ? d.getRotation() : 0;
    }

    @PluginMethod
    public void setZoom(PluginCall call) {
        final float ratio = call.getFloat("ratio", 1f);
        getActivity().runOnUiThread(() -> {
            if (camera == null) { call.reject("Câmera fechada."); return; }
            camera.getCameraControl().setZoomRatio(ratio);
            call.resolve();
        });
    }

    // ---------------------------------------------------------------- gravação

    @SuppressLint("MissingPermission") // RECORD_AUDIO verificada logo abaixo
    @OptIn(markerClass = ExperimentalPersistentRecording.class)
    @PluginMethod
    public void startRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (videoCapture == null) { call.reject("Câmera fechada."); return; }
            if (recording != null) { call.reject("Já está gravando."); return; }
            recFile = new File(recDir(), REC_PREFIX + System.currentTimeMillis() + ".mp4");
            videoCapture.setTargetRotation(displayRotation());
            PendingRecording pending = videoCapture.getOutput()
                .prepareRecording(getContext(), new FileOutputOptions.Builder(recFile).build());
            boolean audio = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
            if (audio) pending = pending.withAudioEnabled();
            // Persistente: sobrevive a religar o VideoCapture (troca de câmera no meio da gravação).
            pending = pending.asPersistentRecording();
            if (reframer != null) {
                reframer.setEnabled(isLandscape());
                if (analysis != null) analysis.setTargetRotation(displayRotation());
            }
            recMic = null;
            recording = pending.start(ContextCompat.getMainExecutor(getContext()), event -> {
                // Caminho do recorte conta do início real da gravação (t = 0 do arquivo).
                if (event instanceof VideoRecordEvent.Start && reframer != null && analysis != null) reframer.beginPath();
                // Qual microfone o Android escolheu de fato (o áudio abre logo depois do Start).
                if (event instanceof VideoRecordEvent.Start) previewView.postDelayed(() -> {
                    if (recording != null) recMic = readMic(true);
                }, 700);
                // Pausa: o arquivo não guarda o intervalo; o caminho do recorte também não.
                if (event instanceof VideoRecordEvent.Pause && reframer != null) reframer.pausePath();
                if (event instanceof VideoRecordEvent.Resume && reframer != null) reframer.resumePath();
                if (event instanceof VideoRecordEvent.Finalize) onFinalize((VideoRecordEvent.Finalize) event);
            });
            JSObject r = new JSObject();
            r.put("audio", audio);
            call.resolve(r);
        });
    }

    /** Pausa a gravação sem encerrar o arquivo (para voltar o texto ou refazer um trecho). */
    @PluginMethod
    public void pauseRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recording == null) { call.reject("Não está gravando."); return; }
            recording.pause();
            call.resolve();
        });
    }

    @PluginMethod
    public void resumeRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recording == null) { call.reject("Não está gravando."); return; }
            recording.resume();
            call.resolve();
        });
    }

    @PluginMethod
    public void stopRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (recording == null) { call.reject("Não está gravando."); return; }
            stopCall = call;
            recording.stop();
        });
    }

    /** Arquivo pronto: lê os metadados em segundo plano e entrega para a web. */
    private void onFinalize(VideoRecordEvent.Finalize ev) {
        recording = null;
        final File f = recFile;
        final long durNs = ev.getRecordingStats().getRecordedDurationNanos();
        final int error = ev.getError();
        final List<Reframer.Point> path = reframer != null ? reframer.endPath() : null;
        final JSObject mic = recMic != null ? recMic : readMic(false);
        new Thread(() -> {
            JSObject r = new JSObject();
            r.put("path", f.getAbsolutePath());
            r.put("mic", mic);
            r.put("durationMs", durNs / 1_000_000L);
            if (error != VideoRecordEvent.Finalize.ERROR_NONE) r.put("error", error);
            boolean ok = f.exists() && f.length() > 0;
            r.put("ok", ok);
            if (ok) {
                r.put("bytes", f.length());
                readMetadata(f, r);
            }
            // Deitado e com caminho: dá para gerar o vertical (makeVertical).
            int w = r.optInt("width", 0);
            int h = r.optInt("height", 0);
            boolean dual = ok && path != null && path.size() > 1 && w > h;
            r.put("vertical", dual);
            if (path != null) r.put("pathPoints", path.size());
            if (dual) {
                lastRecFile = f;
                lastPath = path;
                lastW = w;
                lastH = h;
                writePath(f, path, w, h); // o vertical ainda pode ser gerado se o app fechar antes
            }
            getActivity().runOnUiThread(() -> {
                if (stopCall != null) {
                    stopCall.resolve(r);
                    stopCall = null;
                } else {
                    // Parou sem a web pedir (app foi para segundo plano): avisa por evento.
                    notifyListeners("recordingFinished", r, true);
                }
            });
        }).start();
    }

    private void readMetadata(File f, JSObject r) {
        MediaMetadataRetriever mmr = new MediaMetadataRetriever();
        try {
            mmr.setDataSource(f.getAbsolutePath());
            int w = parseInt(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = parseInt(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            int rot = parseInt(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            long dur = parseInt(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            int frames = parseInt(mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT));
            boolean swap = rot == 90 || rot == 270;
            r.put("width", swap ? h : w);
            r.put("height", swap ? w : h);
            r.put("frames", frames);
            if (dur > 0) r.put("fpsReal", Math.round(frames * 10000.0 / dur) / 10.0);
        } catch (Exception ignored) {
            // metadados são só informativos
        } finally {
            try { mmr.release(); } catch (Exception ignored) { }
        }
        // Codificador provável: o padrão do sistema para o tipo de vídeo do arquivo.
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(f.getAbsolutePath());
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat fmt = ex.getTrackFormat(i);
                String mime = fmt.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) r.put("audioRate", fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE));
                    if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) r.put("audioChannels", fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
                    if (fmt.containsKey(MediaFormat.KEY_BIT_RATE)) r.put("audioBitrate", fmt.getInteger(MediaFormat.KEY_BIT_RATE));
                    continue;
                }
                if (mime == null || !mime.startsWith("video/") || r.has("codec")) continue;
                r.put("codec", mime);
                MediaFormat probe = MediaFormat.createVideoFormat(mime,
                    fmt.getInteger(MediaFormat.KEY_WIDTH), fmt.getInteger(MediaFormat.KEY_HEIGHT));
                MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
                String name = list.findEncoderForFormat(probe);
                if (name != null) {
                    r.put("encoder", name);
                    for (MediaCodecInfo info : list.getCodecInfos()) {
                        if (info.getName().equals(name)) r.put("encoderHardware", info.isHardwareAccelerated());
                    }
                }
            }
        } catch (Exception ignored) {
            // idem
        } finally {
            ex.release();
        }
    }

    private static int parseInt(String s) {
        try { return s == null ? 0 : Integer.parseInt(s); } catch (NumberFormatException e) { return 0; }
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // Foi para segundo plano gravando: fecha o arquivo direito (o resultado chega por evento).
        if (recording != null) recording.stop();
    }

    // ---------------------------------------------------------------- vertical

    /** Gera o vertical 9:16 da última gravação (caminho do recorte guardado no Finalize). */
    @PluginMethod
    public void makeVertical(PluginCall call) {
        File f = ownFile(call);
        if (f != null && !f.equals(lastRecFile)) readPath(f); // app reaberto: caminho guardado ao lado do vídeo
        if (f == null || !f.equals(lastRecFile) || lastPath == null) {
            call.reject("Sem caminho do recorte para esta gravação.");
            return;
        }
        final List<Reframer.Point> path = lastPath;
        final int w = lastW;
        final int h = lastH;
        // O vertical sai do ORIGINAL com o mesmo tratamento de voz (uma recodificação de áudio só).
        final int level = VoiceDsp.parseLevel(call.getString("voice", "off"));
        getActivity().runOnUiThread(() -> {
            String base = f.getName().replaceFirst("\\.mp4$", "");
            final File out = new File(recDir(), base + "-vertical.mp4");
            exportOut = out;
            try {
                exporter.start(getContext(), f, out, path, w, h, level, new VerticalExporter.Callback() {
                    @Override public void onProgress(int percent) {
                        JSObject ev = new JSObject();
                        ev.put("p", percent);
                        notifyListeners("verticalProgress", ev);
                    }
                    @Override public void onDone(File o) {
                        exportOut = null;
                        new Thread(() -> {
                            JSObject r = new JSObject();
                            r.put("path", o.getAbsolutePath());
                            r.put("ok", o.exists() && o.length() > 0);
                            readMetadata(o, r);
                            call.resolve(r);
                        }).start();
                    }
                    @Override public void onError(String message) {
                        exportOut = null;
                        call.reject("Não foi possível gerar o vertical: " + message);
                    }
                });
            } catch (Exception e) {
                exportOut = null;
                call.reject("Não foi possível gerar o vertical: " + e.getMessage(), "EXPORT", e);
            }
        });
    }

    /** Cancela o que estiver sendo gerado depois da gravação (vertical e/ou voz tratada). */
    @PluginMethod
    public void cancelVertical(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (exporter.running()) {
                exporter.cancel();
                if (exportOut != null) //noinspection ResultOfMethodCallIgnored
                    exportOut.delete();
                exportOut = null;
            }
            if (voiceExporter.running()) {
                voiceExporter.cancel();
                if (voiceOut != null) //noinspection ResultOfMethodCallIgnored
                    voiceOut.delete();
                voiceOut = null;
            }
            call.resolve();
        });
    }

    // ---------------------------------------------------------------- voz

    /** Cópia da gravação com a voz tratada (vídeo copiado; o original fica intacto). */
    @PluginMethod
    public void treatAudio(PluginCall call) {
        File f = ownFile(call);
        final int level = VoiceDsp.parseLevel(call.getString("voice", "leve"));
        if (f == null || level == VoiceDsp.OFF) {
            call.reject("Nada a tratar.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            String base = f.getName().replaceFirst("\\.mp4$", "");
            final File out = new File(recDir(), base + "-voz.mp4");
            voiceOut = out;
            try {
                voiceExporter.start(getContext(), f, out, null, 0, 0, level, new VerticalExporter.Callback() {
                    @Override public void onProgress(int percent) {
                        JSObject ev = new JSObject();
                        ev.put("p", percent);
                        notifyListeners("voiceProgress", ev);
                    }
                    @Override public void onDone(File o) {
                        voiceOut = null;
                        new Thread(() -> {
                            JSObject r = new JSObject();
                            r.put("path", o.getAbsolutePath());
                            r.put("ok", o.exists() && o.length() > 0);
                            readMetadata(o, r);
                            call.resolve(r);
                        }).start();
                    }
                    @Override public void onError(String message) {
                        voiceOut = null;
                        call.reject("Não foi possível tratar a voz: " + message);
                    }
                });
            } catch (Exception e) {
                voiceOut = null;
                call.reject("Não foi possível tratar a voz: " + e.getMessage(), "EXPORT", e);
            }
        });
    }

    /** Microfone que vai gravar (ou que está gravando): tipo, nome e taxa. */
    @PluginMethod
    public void micInfo(PluginCall call) {
        call.resolve(readMic(recording != null));
    }

    /**
     * @param active true = lê a gravação em andamento (dispositivo e fonte reais, efeitos do
     *               sistema aplicados); false = estima pelo dispositivo de entrada preferido.
     */
    private JSObject readMic(boolean active) {
        JSObject m = new JSObject();
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            AudioDeviceInfo dev = null;
            if (active) {
                for (AudioRecordingConfiguration c : am.getActiveRecordingConfigurations()) {
                    if (c.getAudioDevice() == null) continue;
                    dev = c.getAudioDevice();
                    m.put("rate", c.getFormat().getSampleRate());
                    m.put("source", c.getClientAudioSource());
                    StringBuilder fx = new StringBuilder();
                    for (AudioEffect.Descriptor d : c.getClientEffects()) fx.append(fx.length() > 0 ? ", " : "").append(d.name);
                    for (AudioEffect.Descriptor d : c.getEffects()) fx.append(fx.length() > 0 ? ", " : "").append(d.name);
                    m.put("effects", fx.toString());
                    m.put("live", true);
                    break;
                }
            }
            if (dev == null) {
                // Mesma preferência do Android ao gravar: USB > fone com fio > interno.
                int best = -1;
                for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
                    int p = micRank(d.getType());
                    if (p > best) { best = p; dev = d; }
                }
            }
            if (dev != null) {
                m.put("type", micKind(dev.getType()));
                CharSequence name = dev.getProductName();
                m.put("name", name != null ? name.toString() : "");
                if (!m.has("rate")) {
                    int max = 0;
                    for (int r : dev.getSampleRates()) max = Math.max(max, r);
                    if (max > 0) m.put("rate", max);
                }
            }
        } catch (Exception ignored) {
            // só informativo
        }
        return m;
    }

    private static int micRank(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_ACCESSORY:
                return 3;
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
                return 2;
            case AudioDeviceInfo.TYPE_BUILTIN_MIC:
                return 1;
            default:
                return 0;
        }
    }

    private static String micKind(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_ACCESSORY:
                return "usb";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
                return "fio";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
                return "bluetooth";
            case AudioDeviceInfo.TYPE_BUILTIN_MIC:
                return "interno";
            default:
                return "outro";
        }
    }

    @Override
    protected void handleOnDestroy() {
        exporter.cancel();
        voiceExporter.cancel();
        if (reframer != null) reframer.close();
        if (analysisExec != null) analysisExec.shutdown();
        // Gravação persistente não para sozinha no unbind: fecha o arquivo explicitamente.
        if (recording != null) recording.stop();
        if (provider != null) provider.unbindAll();
        super.handleOnDestroy();
    }

    // ---------------------------------------------------------------- arquivos

    // ---------- Gravação aguardando ação (sobrevive ao app fechar) ----------
    private static File pathFile(File video) {
        return new File(video.getParentFile(), video.getName().replaceFirst("\\.mp4$", "") + ".path");
    }

    private static void writePath(File video, List<Reframer.Point> path, int w, int h) {
        StringBuilder sb = new StringBuilder();
        sb.append(w).append(' ').append(h).append('\n');
        for (Reframer.Point p : path) sb.append(p.t).append(' ').append(p.c).append('\n');
        try (OutputStream out = new FileOutputStream(pathFile(video))) {
            out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) { }
    }

    private void readPath(File video) {
        File pf = pathFile(video);
        if (!pf.exists()) return;
        try (InputStream in = new FileInputStream(pf)) {
            String[] lines = new String(readAll(in), StandardCharsets.UTF_8).split("\n");
            String[] wh = lines[0].trim().split(" ");
            List<Reframer.Point> path = new ArrayList<>();
            for (int i = 1; i < lines.length; i++) {
                String[] p = lines[i].trim().split(" ");
                if (p.length == 2) path.add(new Reframer.Point(Double.parseDouble(p[0]), Double.parseDouble(p[1])));
            }
            if (path.size() < 2) return;
            lastRecFile = video;
            lastPath = path;
            lastW = Integer.parseInt(wh[0]);
            lastH = Integer.parseInt(wh[1]);
        } catch (Exception ignored) { }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[1 << 14];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
    }

    /**
     * Apaga gravações antigas, menos a que a página ainda mostra (keep = caminho do original; as
     * derivadas -voz/-vertical/.path têm o mesmo começo de nome). Devolve quais de keep ainda existem.
     */
    @PluginMethod
    public void cleanupRecordings(PluginCall call) {
        List<String> bases = new ArrayList<>();
        JSArray keep = call.getArray("keep", new JSArray());
        JSArray kept = new JSArray();
        for (int i = 0; i < keep.length(); i++) {
            String p = keep.optString(i, "");
            File k = new File(p);
            if (!k.getName().startsWith(REC_PREFIX)) continue;
            bases.add(k.getName().replaceFirst("\\.mp4$", ""));
            if (k.exists() && k.getParentFile() != null && k.getParentFile().equals(recDir())) kept.put(p);
        }
        File[] all = recDir().listFiles((d, name) -> name.startsWith(REC_PREFIX));
        if (all != null) for (File f : all) {
            boolean mine = false;
            for (String b : bases) if (f.getName().startsWith(b)) { mine = true; break; }
            //noinspection ResultOfMethodCallIgnored
            if (!mine) f.delete();
        }
        JSObject r = new JSObject();
        r.put("kept", kept);
        call.resolve(r);
    }

    private File recDir() {
        File d = getContext().getExternalFilesDir(Environment.DIRECTORY_MOVIES);
        if (d == null) d = new File(getContext().getFilesDir(), "movies");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    /** Só aceita arquivos de gravação do próprio app (nunca um caminho arbitrário vindo da web). */
    private File ownFile(PluginCall call) {
        String path = call.getString("path");
        if (path == null) return null;
        try {
            File f = new File(path).getCanonicalFile();
            File dir = recDir().getCanonicalFile();
            if (f.getParentFile() == null || !f.getParentFile().equals(dir)) return null;
            if (!f.getName().startsWith(REC_PREFIX) || !f.exists()) return null;
            return f;
        } catch (IOException e) {
            return null;
        }
    }

    // ---------- Pasta escolhida para salvar (Storage Access Framework) ----------
    /** Abre o seletor de pastas do Android; a permissão fica guardada (vale depois de reiniciar). */
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, i, "folderPicked");
    }

    @ActivityCallback
    private void folderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri tree = data != null ? data.getData() : null;
        if (result.getResultCode() != android.app.Activity.RESULT_OK || tree == null) {
            JSObject r = new JSObject();
            r.put("cancelled", true);
            call.resolve(r);
            return;
        }
        ContentResolver cr = getContext().getContentResolver();
        try {
            cr.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException e) {
            call.reject("O Android não liberou essa pasta. Escolha outra.");
            return;
        }
        JSObject r = new JSObject();
        r.put("uri", tree.toString());
        r.put("name", folderLabel(tree));
        call.resolve(r);
    }

    /** "primary:Movies/Vídeos" → "Movies/Vídeos"; outro volume (cartão) → "Cartão SD: pasta". */
    private static String folderLabel(Uri tree) {
        String id = DocumentsContract.getTreeDocumentId(tree);
        int c = id.indexOf(':');
        if (c < 0) return id;
        String vol = id.substring(0, c), path = id.substring(c + 1);
        if (path.isEmpty()) path = "(raiz)";
        return "primary".equals(vol) ? path : "Cartão SD: " + path;
    }

    /** Copia o vídeo para a pasta escolhida. Devolve o nome da pasta, ou lança se perdeu o acesso. */
    private String saveToTree(File f, String name, Uri tree) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        Uri doc;
        try {
            doc = DocumentsContract.createDocument(cr, parent, "video/mp4", name);
        } catch (Exception e) {
            throw new IOException("sem acesso à pasta");
        }
        if (doc == null) throw new IOException("sem acesso à pasta");
        try (InputStream in = new FileInputStream(f); OutputStream out = cr.openOutputStream(doc)) {
            if (out == null) throw new IOException("sem saída");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } catch (IOException e) {
            try { DocumentsContract.deleteDocument(cr, doc); } catch (Exception ignored) { }
            throw e;
        }
        return folderLabel(tree);
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        File f = ownFile(call);
        if (f == null) { call.reject("Arquivo não encontrado."); return; }
        String name = call.getString("name", f.getName());
        String folder = call.getString("folder");
        boolean folderFailed = false;
        if (folder != null && !folder.isEmpty()) {
            try {
                String label = saveToTree(f, name, Uri.parse(folder));
                JSObject r = new JSObject();
                r.put("folder", label);
                r.put("custom", true);
                call.resolve(r);
                return;
            } catch (Exception e) {
                // Pasta apagada / acesso revogado: cai na galeria e avisa.
                folderFailed = true;
            }
        }
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
        v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/Teleprompter");
        v.put(MediaStore.Video.Media.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
        if (uri == null) { call.reject("Não foi possível salvar na galeria."); return; }
        try (InputStream in = new FileInputStream(f); OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new IOException("sem saída");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } catch (IOException e) {
            cr.delete(uri, null, null);
            call.reject("Não foi possível salvar na galeria: " + e.getMessage());
            return;
        }
        v.clear();
        v.put(MediaStore.Video.Media.IS_PENDING, 0);
        cr.update(uri, v, null, null);
        JSObject r = new JSObject();
        r.put("folder", "Movies/Teleprompter");
        if (folderFailed) r.put("folderFailed", true);
        call.resolve(r);
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        File f = ownFile(call);
        if (f == null) { call.reject("Arquivo não encontrado."); return; }
        Context ctx = getContext();
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f);
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("video/mp4");
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getActivity().startActivity(Intent.createChooser(send, "Compartilhar vídeo"));
        call.resolve();
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        File f = ownFile(call);
        JSObject r = new JSObject();
        r.put("deleted", f != null && f.delete());
        call.resolve(r);
    }

    /** Exportar roteiros: grava em Downloads (a WebView não faz download por <a download>). */
    @PluginMethod
    public void saveText(PluginCall call) {
        String name = call.getString("name", "teleprompter.txt");
        String text = call.getString("text", "");
        String mime = call.getString("mime", "text/plain");
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.Downloads.DISPLAY_NAME, name);
        v.put(MediaStore.Downloads.MIME_TYPE, mime);
        v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) { call.reject("Não foi possível salvar."); return; }
        try (OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new IOException("sem saída");
            out.write(text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            cr.delete(uri, null, null);
            call.reject("Não foi possível salvar: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    // ---------------------------------------------------------------- utilidades

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        instance = this;
        remoteKeys = on;
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = cm != null ? cm.getPrimaryClip() : null;
            String text = "";
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence cs = clip.getItemAt(0).coerceToText(getContext());
                if (cs != null) text = cs.toString();
            }
            JSObject r = new JSObject();
            r.put("text", text);
            call.resolve(r);
        });
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    // ---------------------------------------------------------------- atualização

    /** Só baixa APK das Releases DESTE repositório. */
    private static final String UPDATE_PREFIX = "https://github.com/gleibson-crn/teleprompter/releases/download/";

    private File updateFile() {
        return new File(new File(getContext().getCacheDir(), "updates"), "update.apk");
    }

    @PluginMethod
    public void appVersion(PluginCall call) {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject r = new JSObject();
            r.put("name", pi.versionName);
            r.put("code", pi.getLongVersionCode());
            call.resolve(r);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    /**
     * Baixa o APK novo e abre o instalador do Android (o usuário só toca em Instalar).
     * App fora da loja não pode se instalar sem esse toque. O Android também recusa um
     * APK assinado com outra chave, então um arquivo trocado não substitui o app.
     */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        final String url = call.getString("url", "");
        if (!url.startsWith(UPDATE_PREFIX) || !url.endsWith(".apk")) {
            call.reject("Endereço de atualização inválido.", "URL");
            return;
        }
        final Context ctx = getContext();
        if (!ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            call.reject("Ative \"Permitir desta fonte\" para o Teleprompter e volte ao app.", "PERMISSION");
            return;
        }
        new Thread(() -> {
            File apk = updateFile();
            //noinspection ResultOfMethodCallIgnored
            apk.getParentFile().mkdirs();
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                if (c.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (pi == null || !ctx.getPackageName().equals(pi.packageName)) {
                    throw new IOException("o arquivo baixado não é o Teleprompter");
                }
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                call.resolve();
            } catch (Exception e) {
                //noinspection ResultOfMethodCallIgnored
                apk.delete();
                call.reject("Não foi possível baixar a atualização: " + e.getMessage(), "DOWNLOAD", e);
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }
}
