package org.meshmessenger.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import org.meshmessenger.app.radio.RadioPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin: the radio service that stays connected (radio/RadioService.java).
        registerPlugin(RadioPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
