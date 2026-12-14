package com.idealab.bioprocessstudio;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

public class MainActivity extends AppCompatActivity {

    private static final String APP_URL = BuildConfig.VERCEL_APP_URL;
    private static final String ALLOWED_HOST = "bioprocess-ai.vercel.app";

    private SwipeRefreshLayout swipeRefresh;
    private WebView webView;
    private ProgressBar loadingProgress;
    private LinearLayout splashOverlay;
    private LinearLayout offlineOverlay;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean pullToRefreshAllowed = true;
    private boolean hasMainFrameError = false;
    private boolean splashDismissed = false;
    private long lastBackPressMs = 0L;

    private final Runnable splashTimeoutRunnable = this::dismissSplash;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        configureSystemBars();
        setContentView(R.layout.activity_main);

        FrameLayout rootContainer = findViewById(R.id.rootContainer);
        swipeRefresh = findViewById(R.id.swipeRefresh);
        webView = findViewById(R.id.webView);
        loadingProgress = findViewById(R.id.loadingProgress);
        splashOverlay = findViewById(R.id.splashOverlay);
        offlineOverlay = findViewById(R.id.offlineOverlay);
        Button retryBtn = findViewById(R.id.retryBtn);

        applySafeWindowInsets(rootContainer);
        configureSwipeRefresh();
        configureWebView();
        configureBackNavigation();

        retryBtn.setOnClickListener(v -> loadAppUrl());

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
            dismissSplash();
        } else {
            mainHandler.postDelayed(splashTimeoutRunnable, 4500L);
            loadAppUrl();
        }
    }

    private void configureSystemBars() {
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }
    }

    private void applySafeWindowInsets(View rootContainer) {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private void configureSwipeRefresh() {
        swipeRefresh.setColorSchemeColors(
                Color.parseColor("#10B981"),
                Color.parseColor("#06B6D4")
        );
        swipeRefresh.setProgressBackgroundColorSchemeColor(Color.parseColor("#0A121C"));
        swipeRefresh.setOnChildScrollUpCallback((parent, child) ->
                !pullToRefreshAllowed || webView.getScrollY() > 0);
        swipeRefresh.setOnRefreshListener(() -> {
            if (isNetworkAvailable()) {
                hasMainFrameError = false;
                webView.reload();
            } else {
                swipeRefresh.setRefreshing(false);
                showOfflineState();
            }
        });
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void configureWebView() {
        webView.setBackgroundColor(Color.parseColor("#050A0F"));
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        // LOAD_DEFAULT respects Vercel max-age=0, must-revalidate + ETag headers so live deploys update immediately
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new TouchBridge(), "BioprocessNativeBridge");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 80) {
                    dismissSplash();
                }
                if (newProgress < 100) {
                    loadingProgress.setVisibility(View.VISIBLE);
                    loadingProgress.setProgress(newProgress);
                } else {
                    loadingProgress.setVisibility(View.GONE);
                    swipeRefresh.setRefreshing(false);
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                hasMainFrameError = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                swipeRefresh.setRefreshing(false);
                loadingProgress.setVisibility(View.GONE);
                if (!hasMainFrameError) {
                    offlineOverlay.setVisibility(View.GONE);
                    webView.setVisibility(View.VISIBLE);
                    injectTouchGuardJs();
                }
                dismissSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    hasMainFrameError = true;
                    swipeRefresh.setRefreshing(false);
                    loadingProgress.setVisibility(View.GONE);
                    dismissSplash();
                    showOfflineState();
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) {
                    return false;
                }
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

                if (("http".equals(scheme) || "https".equals(scheme)) && host.endsWith(ALLOWED_HOST)) {
                    return false;
                }

                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    startActivity(intent);
                } catch (Exception ignored) {
                    Toast.makeText(MainActivity.this, "Cannot open link on this device.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(intent);
                } catch (Exception ignored) {
                    Toast.makeText(MainActivity.this, "Download not supported for this link.", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void injectTouchGuardJs() {
        // Prevent Chart.js canvases, culture scrubber slider, and horizontal carousels from triggering pull-to-refresh
        String js = "(function(){"
                + "if(window.__bpTouchHooked)return;"
                + "window.__bpTouchHooked=true;"
                + "function lockIfInteractive(t){"
                + "  if(!t||!t.closest)return;"
                + "  var interactive=t.closest('canvas,input[type=\"range\"],[role=\"dialog\"],.overflow-x-auto,.overflow-y-auto,#quickBatchTrack');"
                + "  if(interactive&&window.BioprocessNativeBridge){window.BioprocessNativeBridge.setPullRefreshAllowed(false);}"
                + "}"
                + "function unlock(){if(window.BioprocessNativeBridge){window.BioprocessNativeBridge.setPullRefreshAllowed(true);}}"
                + "document.addEventListener('touchstart',function(e){lockIfInteractive(e.target);},{passive:true});"
                + "document.addEventListener('touchend',unlock,{passive:true});"
                + "document.addEventListener('touchcancel',unlock,{passive:true});"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    private void loadAppUrl() {
        if (!isNetworkAvailable()) {
            dismissSplash();
            showOfflineState();
            return;
        }
        hasMainFrameError = false;
        offlineOverlay.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        webView.loadUrl(APP_URL);
    }

    private void showOfflineState() {
        webView.setVisibility(View.INVISIBLE);
        offlineOverlay.setVisibility(View.VISIBLE);
    }

    private void dismissSplash() {
        if (splashDismissed) return;
        splashDismissed = true;
        mainHandler.removeCallbacks(splashTimeoutRunnable);
        splashOverlay.animate()
                .alpha(0f)
                .setDuration(260L)
                .withEndAction(() -> splashOverlay.setVisibility(View.GONE))
                .start();
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network active = cm.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
        return caps != null && (
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        );
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (offlineOverlay.getVisibility() == View.VISIBLE) {
                    finish();
                    return;
                }
                if (webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPressMs < 2000L) {
                    finish();
                } else {
                    lastBackPressMs = now;
                    Toast.makeText(MainActivity.this, "Press back again to exit BioprocessStudio", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onPause() {
        webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private final class TouchBridge {
        @JavascriptInterface
        public void setPullRefreshAllowed(boolean allowed) {
            pullToRefreshAllowed = allowed;
        }
    }
}
