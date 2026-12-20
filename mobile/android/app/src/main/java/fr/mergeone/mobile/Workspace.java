package fr.mergeone.mobile;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only the server chosen at build time may provide a top-level page. */
final class Workspace {
    static final String ID = "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
    private static final Pattern AFFAIRE = Pattern.compile("/dashboard/affaires/(" + ID + ")(?:/.*)?");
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

    /** The affaire a page of the workspace belongs to, or null. */
    String affaire(String target) {
        if (!contains(target)) return null;
        String path = rawPath(target);
        Matcher found = AFFAIRE.matcher(path == null ? "" : path);
        return found.matches() ? found.group(1).toLowerCase(Locale.ROOT) : null;
    }

    /** The sign-in page: whoever reads the screen next may be another member. */
    boolean signIn(String target) {
        return contains(target) && "/login".equals(rawPath(target));
    }

    /** A page the server gives to a signed-in member only. */
    boolean member(String target) {
        if (!contains(target)) return false;
        String path = rawPath(target);
        return "/dashboard".equals(path) || path != null && path.startsWith("/dashboard/");
    }

    private static String rawPath(String target) {
        return URI.create(target).getRawPath();
    }

    String home() {
        return origin.resolve("/dashboard").toString();
    }
}
