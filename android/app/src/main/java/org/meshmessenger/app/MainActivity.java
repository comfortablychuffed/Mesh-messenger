// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app;

import android.os.Build;
import android.os.Bundle;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import org.meshmessenger.app.radio.RadioPlugin;

public class MainActivity extends BridgeActivity {
    /** Between onStart and onStop: the screens are visible. */
    private boolean shown;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin: the radio service that stays connected (radio/RadioService.java).
        registerPlugin(RadioPlugin.class);
        super.onCreate(savedInstanceState);
        // The screens run in WebView's own process. Android may end that process to free memory,
        // most often while the app sits in the background. Left unhandled, that ends the whole
        // app, and the radio connection with it. Handled, only the screens close: the activity
        // finishes (or opens again with new screens if it is on screen) and the service carries on.
        if (bridge != null) {
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                    // A crash could happen again at once, so only a page Android ended is opened again.
                    boolean reopen = shown && !crashed && !isFinishing();
                    RadioPlugin.screensGone(crashed, reopen);
                    if (reopen) recreate();
                    else finish();
                    return true;
                }
            });
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        shown = true;
    }

    @Override
    public void onStop() {
        shown = false;
        super.onStop();
    }
}
