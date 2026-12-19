package fr.mergeone.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ProgressBar;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.util.function.Consumer;

/** MergeOne owns the session. No JavaScript interface or native credential store. */
final class WorkspaceBrowser extends WebViewClient {
    // What the page shown states of itself for a reading (SurveyOrigin on the site): text to display, read once on request.
    private static final String ORIGIN = "(function(){var d=document.documentElement.dataset;"
        + "return [d.releveAffaireId,d.releveAffaire,d.relevePosteId,d.relevePoste,d.releveZone]"
        + ".map(function(v){return String(v||'').replace(/\\s+/g,' ')}).join('\\n')})()";
    private final Workspace workspace = new Workspace(BuildConfig.WEB_ORIGIN);
    private final Activity activity;
    private final DocumentPicker picker;
    private final Runnable historyChanged;
    private final Runnable signedOut;
    private boolean signedOutTold;
    private final ProgressBar loading;
    private final View offline;
    private WebView browser;

    WorkspaceBrowser(Activity activity, Runnable historyChanged, Runnable signedOut) {
        this.activity = activity;
        this.historyChanged = historyChanged;
        this.signedOut = signedOut;
        picker = new DocumentPicker(activity);
        loading = activity.findViewById(R.id.loading);
        offline = activity.findViewById(R.id.offline);
        browser = activity.findViewById(R.id.browser);
        configure();
    }

    @SuppressLint("SetJavaScriptEnabled") // Required by the same-origin Next.js application.
    private void configure() {
        WebSettings settings = browser.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browser, false);
        browser.setWebViewClient(this);
        browser.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int progress) {
                loading.setProgress(progress);
                loading.setVisibility(progress < 100 && view.isShown() ? View.VISIBLE : View.GONE);
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result,
                                                        FileChooserParams params) {
                return workspace.contains(view.getUrl()) && picker.open(result, params);
            }
        });
        browser.setDownloadListener((url, agent, disposition, type, length) -> blocked());
    }

    void home() {
        showOffline(false);
        browser.loadUrl(workspace.home());
    }

    void retry() {
        if (offline.getVisibility() == View.VISIBLE || !workspace.contains(browser.getUrl())) home();
        else browser.reload();
    }

    /** The page shown, as the origin of a reading opened now: outside an affaire, or unavailable, it is a free one. */
    void shown(Consumer<Origin> result) {
        String affaire = offline.getVisibility() == View.VISIBLE ? null : workspace.affaire(browser.getUrl());
        if (affaire == null) {
            result.accept(Origin.FREE);
            return;
        }
        // A renderer that never answers must not keep the reading closed.
        boolean[] answered = { false };
        Consumer<String[]> once = labels -> {
            if (answered[0]) return;
            answered[0] = true;
            result.accept(Origin.of(affaire, labels));
        };
        new Handler(Looper.getMainLooper()).postDelayed(() -> once.accept(null), 500);
        browser.evaluateJavascript(ORIGIN, value -> {
            String[] labels = null;
            try {
                Object text = value == null ? null : new JSONTokener(value).nextValue();
                if (text instanceof String) labels = ((String) text).split("\n", -1);
            } catch (JSONException unreadable) {
                labels = null;
            }
            once.accept(labels);
        });
    }

    boolean canGoBack() { return browser.canGoBack(); }
    void back() {
        showOffline(false);
        browser.goBack();
    }
    void pause() { browser.onPause(); }
    void resume() { browser.onResume(); }

    void fileResult(int requestCode, int resultCode, Intent data) {
        picker.finish(requestCode, resultCode, data);
    }

    void destroy() {
        picker.cancel();
        ((ViewGroup) browser.getParent()).removeView(browser);
        browser.destroy();
    }

    private void showOffline(boolean failed) {
        loading.setVisibility(View.GONE);
        offline.setVisibility(failed ? View.VISIBLE : View.GONE);
        browser.setVisibility(failed ? View.INVISIBLE : View.VISIBLE);
        historyChanged.run();
    }

    private void blocked() {
        Toast.makeText(activity, R.string.blocked, Toast.LENGTH_LONG).show();
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!request.isForMainFrame() || workspace.contains(url.toString())) return false;
        if (request.hasGesture() && "https".equals(url.getScheme())
                && url.getHost() != null && url.getUserInfo() == null) {
            new AlertDialog.Builder(activity)
                .setTitle(R.string.external_title)
                .setMessage(activity.getString(R.string.external_text, url.getHost()))
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.external_open, (dialog, button) -> {
                    try {
                        activity.startActivity(new Intent(Intent.ACTION_VIEW, url)
                            .addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (ActivityNotFoundException unavailable) {
                        blocked();
                    }
                }).show();
        } else blocked();
        return true;
    }

    // WebView can skip shouldOverrideUrlLoading for a form POST.
    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (!request.isForMainFrame() || workspace.contains(request.getUrl().toString())) return null;
        return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null,
            new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
        if (!workspace.contains(url)) {
            view.stopLoading();
            showOffline(true);
            return;
        }
        showOffline(false);
    }

    @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
        // Once per sign-out: sign-up and the legal pages lead back to the sign-in page without a new session.
        if (workspace.signIn(url)) {
            if (!signedOutTold) signedOut.run();
            signedOutTold = true;
        } else if (workspace.member(url)) signedOutTold = false;
        historyChanged.run();
    }

    @Override public void onPageFinished(WebView view, String url) {
        loading.setVisibility(View.GONE);
        historyChanged.run();
    }

    @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) showOffline(true);
    }

    @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
        if (request.isForMainFrame() && error.getStatusCode() >= 500) showOffline(true);
    }

    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        ViewGroup parent = (ViewGroup) view.getParent();
        destroy();
        browser = new WebView(activity);
        browser.setId(R.id.browser);
        browser.setSaveEnabled(false);
        parent.addView(browser, 0);
        configure();
        showOffline(true);
        return true;
    }
}
