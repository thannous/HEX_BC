package fr.mergeone.mobile;

import java.net.URI;

/** Only the server chosen at build time may provide a top-level page. */
final class Workspace {
    private final URI origin;

    Workspace(String origin) {
        this.origin = URI.create(origin);
    }

    boolean contains(String target) {
        if (target == null) return false;
        try {
            URI url = URI.create(target);
            return origin.getScheme().equalsIgnoreCase(url.getScheme())
                && origin.getRawAuthority().equalsIgnoreCase(url.getRawAuthority())
                && url.getRawUserInfo() == null;
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    String home() {
        return origin.resolve("/dashboard").toString();
    }
}
