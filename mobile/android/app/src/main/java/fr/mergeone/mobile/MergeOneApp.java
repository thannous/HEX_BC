package fr.mergeone.mobile;

import android.app.Application;

/** In-memory readings survive a recreated launcher activity, never process death. */
public final class MergeOneApp extends Application {
    final Reading reading = new Reading();
}
