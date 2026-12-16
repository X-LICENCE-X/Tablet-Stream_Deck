package com.tabletdeck.app;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Full-screen shell around the deck page served by the PC (reached over USB via `adb reverse`).
 * Shows "Waiting for PC" and retries by itself until the server is reachable.
 */
public class MainActivity extends Activity {
    private static final String DECK_URL = "http://localhost:8765/";
    private static final int BG = 0xFF0E0F12;
    private static final long RETRY_MS = 2000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView web;
    private View waiting;
    private boolean loadFailed;

    private final Runnable retry = new Runnable() {
        @Override public void run() {
            if (loadFailed) web.loadUrl(DECK_URL);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WebView.setWebContentsDebuggingEnabled(true); // lets the PC inspect the page over USB

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BG);

        web = new WebView(this);
        web.setBackgroundColor(BG);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setHapticFeedbackEnabled(false);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new DeckClient());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        waiting = buildWaitingView();
        root.addView(waiting, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
        web.loadUrl(DECK_URL);
    }

    private View buildWaitingView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(BG);

        View dot = new View(this);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(0xFFEF4444);
        dot.setBackground(circle);
        int d = dp(18);
        box.addView(dot, new LinearLayout.LayoutParams(d, d));

        TextView title = new TextView(this);
        title.setText("Waiting for PC…");
        title.setTextColor(0xFFF2F3F5);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        title.setPadding(0, dp(14), 0, dp(6));
        box.addView(title);

        TextView hint = new TextView(this);
        hint.setText("Plug in the cable and run start.bat on the PC. This connects by itself.");
        hint.setTextColor(0xFF9AA0AA);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        hint.setGravity(Gravity.CENTER);
        box.addView(hint);

        dot.animate().alpha(0.25f).setDuration(700).withEndAction(new Runnable() {
            boolean dim = true;
            @Override public void run() {
                dim = !dim;
                dot.animate().alpha(dim ? 0.25f : 1f).setDuration(700).withEndAction(this);
            }
        });
        box.setVisibility(View.GONE);
        return box;
    }

    private class DeckClient extends WebViewClient {
        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            loadFailed = false;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
            if (!req.isForMainFrame()) return;
            loadFailed = true;
            waiting.setVisibility(View.VISIBLE);
            handler.removeCallbacks(retry);
            handler.postDelayed(retry, RETRY_MS);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!loadFailed) waiting.setVisibility(View.GONE);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            return false; // keep everything inside the app
        }
    }

    @Override
    public void onBackPressed() {
        // Back = previous deck page; on the first page, send the app to the background.
        web.evaluateJavascript(
            "(typeof navStack !== 'undefined' && navStack.length) ? (goBack(), true) : false",
            new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String value) {
                    if (!"true".equals(value)) moveTaskToBack(true);
                }
            });
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        hideSystemBars();
        if (loadFailed) { handler.removeCallbacks(retry); web.loadUrl(DECK_URL); }
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }
}
