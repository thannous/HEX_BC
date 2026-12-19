package fr.mergeone.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.widget.PopupMenu;
import android.window.OnBackInvokedDispatcher;

public final class MainActivity extends Activity {
    private WorkspaceBrowser browser;
    private Measurements measurements;
    private BackRegistration backRegistration;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        setContentView(R.layout.workspace);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            findViewById(android.R.id.content).setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        if (Build.VERSION.SDK_INT >= 33) backRegistration = new BackRegistration();
        measurements = new Measurements(this, this::updateBack);
        browser = new WorkspaceBrowser(this, this::updateBack, measurements::signedOut);
        findViewById(R.id.back).setOnClickListener(v -> goBack());
        findViewById(R.id.measure).setOnClickListener(v -> browser.shown(measurements::open));
        findViewById(R.id.work_offline).setOnClickListener(v -> browser.shown(measurements::open));
        findViewById(R.id.retry).setOnClickListener(v -> browser.retry());
        findViewById(R.id.menu).setOnClickListener(this::menu);
        updateBack();
        browser.home();
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        measurements.resize();
    }

    private void menu(View anchor) {
        PopupMenu actions = new PopupMenu(this, anchor);
        actions.getMenu().add(R.string.home).setOnMenuItemClickListener(item -> {
            browser.home();
            return true;
        });
        actions.getMenu().add(R.string.refresh).setOnMenuItemClickListener(item -> {
            browser.retry();
            return true;
        });
        actions.show();
    }

    private void updateBack() {
        View back = findViewById(R.id.back);
        back.setEnabled(browser.canGoBack());
        back.setAlpha(back.isEnabled() ? 1f : .32f);
        if (Build.VERSION.SDK_INT >= 33) {
            backRegistration.setActive(measurements.visible() || browser.canGoBack());
        }
    }

    private void goBack() {
        if (measurements.visible()) measurements.close();
        else if (browser.canGoBack()) browser.back();
    }

    // Android 13+ routes gestures to BackRegistration. API 29–32 use this callback.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (measurements.visible() || browser.canGoBack()) goBack();
        else super.onBackPressed();
    }

    // Isolate references to API 33 from class loading on older phones.
    private final class BackRegistration {
        private final android.window.OnBackInvokedCallback callback = MainActivity.this::goBack;
        private boolean active;

        void setActive(boolean enabled) {
            if (Build.VERSION.SDK_INT < 33 || enabled == active) return;
            active = enabled;
            if (enabled) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            else getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(callback);
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        browser.fileResult(requestCode, resultCode, data);
    }

    @Override protected void onPause() {
        browser.pause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        browser.resume();
    }

    @Override protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= 33) backRegistration.setActive(false);
        browser.destroy();
        super.onDestroy();
    }
}
