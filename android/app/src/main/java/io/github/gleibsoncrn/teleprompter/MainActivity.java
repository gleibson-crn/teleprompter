package io.github.gleibsoncrn.teleprompter;

import android.os.Bundle;
import android.view.KeyEvent;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin local (câmera/gravação nativas) — registrado antes do bridge subir.
        registerPlugin(TeleprompterCameraPlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * Disparador Bluetooth (bastão de selfie, controle de câmera) chega como Volume +/−, Câmera ou
     * Play/Pause. O sistema usaria Volume para mudar o volume e o WebView nunca veria a tecla:
     * enquanto o teleprompter está aberto, a tecla vira o evento "remoteKey" para a página.
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (TeleprompterCameraPlugin.handleRemoteKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }
}
