package io.github.amossdvir1.celeste;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    /** Whether the app is on screen. The background service leaves notifications to the app while it is. */
    static volatile boolean visible;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CelesteNativePlugin.class);
        super.onCreate(savedInstanceState);
        // A page an assistant made is shown in a frame (phone/src/FileViewer.tsx). A frame may not start apps of the phone by itself (tel:, intent:
        // and the like, which Capacitor would hand to Android): only the app's own page may.
        if (getBridge() != null) getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame()) return super.shouldOverrideUrlLoading(view, request);
                String scheme = request.getUrl().getScheme();
                return scheme == null || !(scheme.equals("blob") || scheme.equals("http") || scheme.equals("https") || scheme.equals("about") || scheme.equals("data"));
            }
        });
        if (savedInstanceState == null) shared(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        shared(intent);
    }

    /** Text or a link shared to Celeste from another app: kept for the app to start a chat with. */
    private void shared(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null || text.toString().trim().isEmpty()) return;
        String t = text.toString().trim();
        // A shared link often comes with the page's title as the subject: both, title first.
        if (subject != null && !subject.trim().isEmpty() && !t.contains(subject.trim())) t = subject.trim() + "\n" + t;
        if (t.length() > 20_000) t = t.substring(0, 20_000);
        CelesteNativePlugin.share(t);
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
    }

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }
}
