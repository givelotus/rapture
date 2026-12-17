use std::fmt;
use url::Url;

/// Maximum length accepted for an external URL request.
pub const MAX_EXTERNAL_URL_LEN: usize = 8192;

/// Fixed loopback port used on macOS release builds via `tauri-plugin-localhost`
/// so WKWebView treats the bundled SPA as a secure media-capable origin (`getUserMedia` / WebRTC).
pub const LOCALHOST_MEDIA_PORT: u16 = 14280;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UrlPolicyError {
    Empty,
    TooLong,
    ControlCharacters,
    Malformed,
    DisallowedScheme(String),
}

impl fmt::Display for UrlPolicyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => write!(f, "URL must not be empty"),
            Self::TooLong => write!(f, "URL exceeds maximum allowed length"),
            Self::ControlCharacters => write!(f, "URL contains disallowed control characters"),
            Self::Malformed => write!(f, "URL is malformed"),
            Self::DisallowedScheme(scheme) => {
                write!(f, "URL scheme '{scheme}' is not allowlisted")
            }
        }
    }
}

impl std::error::Error for UrlPolicyError {}

/// Validates an external URL against the strict protocol allowlist:
/// ONLY `https:`, `http:`, and `mailto:` are permitted.
///
/// Rejects `file:`, `javascript:`, `data:`, `smb:`, `ftp:`, `tauri:`, etc.
pub fn validate_external_url(raw: &str) -> Result<Url, UrlPolicyError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(UrlPolicyError::Empty);
    }
    if trimmed.len() > MAX_EXTERNAL_URL_LEN {
        return Err(UrlPolicyError::TooLong);
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(UrlPolicyError::ControlCharacters);
    }

    let parsed = Url::parse(trimmed).map_err(|_| UrlPolicyError::Malformed)?;
    match parsed.scheme() {
        "https" | "http" => {
            if parsed.host_str().is_none() {
                return Err(UrlPolicyError::Malformed);
            }
            Ok(parsed)
        }
        "mailto" => {
            if parsed.path().is_empty() && parsed.query().is_none() {
                return Err(UrlPolicyError::Malformed);
            }
            Ok(parsed)
        }
        other => Err(UrlPolicyError::DisallowedScheme(other.to_owned())),
    }
}

/// Determines whether the main Tauri webview is permitted to navigate directly
/// to `url`. Only local Tauri bundle origins (and localhost dev server in
/// `dev_mode`) are allowed; all other navigations are blocked so untrusted
/// remote content can never acquire Tauri IPC privileges.
pub fn is_allowed_webview_navigation(url: &Url, dev_mode: bool) -> bool {
    let scheme = url.scheme();
    let host = url.host_str();

    if scheme == "tauri" && host == Some("localhost") {
        return true;
    }
    if (scheme == "http" || scheme == "https") && host == Some("tauri.localhost") {
        return true;
    }
    if scheme == "http" && host == Some("localhost") && url.port() == Some(LOCALHOST_MEDIA_PORT) {
        return true;
    }
    if dev_mode
        && scheme == "http"
        && matches!(host, Some("localhost") | Some("127.0.0.1"))
        && url.port() == Some(8080)
    {
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_https_http_and_mailto() {
        assert_eq!(
            validate_external_url("https://rapture.im/docs/")
                .unwrap()
                .as_str(),
            "https://rapture.im/docs/"
        );
        assert_eq!(
            validate_external_url("http://example.com/path?a=1")
                .unwrap()
                .as_str(),
            "http://example.com/path?a=1"
        );
        assert_eq!(
            validate_external_url("mailto:support@rapture.im?subject=Hello")
                .unwrap()
                .as_str(),
            "mailto:support@rapture.im?subject=Hello"
        );
    }

    #[test]
    fn rejects_dangerous_and_unlisted_schemes() {
        let disallowed = [
            ("file:///etc/passwd", "file"),
            ("javascript:alert(1)", "javascript"),
            ("data:text/html,<script>alert(1)</script>", "data"),
            ("smb://evil.example/share", "smb"),
            ("ftp://example.com/file", "ftp"),
            ("tel:+15551234567", "tel"),
            ("tauri://localhost/index.html", "tauri"),
            ("asset://localhost/secret", "asset"),
            ("vbscript:msgbox(1)", "vbscript"),
        ];
        for (input, expected_scheme) in disallowed {
            assert_eq!(
                validate_external_url(input),
                Err(UrlPolicyError::DisallowedScheme(expected_scheme.to_owned())),
                "expected rejection for {input}"
            );
        }
    }

    #[test]
    fn rejects_empty_malformed_control_chars_and_oversized_urls() {
        assert_eq!(validate_external_url(""), Err(UrlPolicyError::Empty));
        assert_eq!(validate_external_url("   "), Err(UrlPolicyError::Empty));
        assert_eq!(
            validate_external_url("not a url"),
            Err(UrlPolicyError::Malformed)
        );
        assert_eq!(
            validate_external_url("https://"),
            Err(UrlPolicyError::Malformed)
        );
        assert_eq!(
            validate_external_url("mailto:"),
            Err(UrlPolicyError::Malformed)
        );
        assert_eq!(
            validate_external_url("https://example.com/\r\nX-Injected: 1"),
            Err(UrlPolicyError::ControlCharacters)
        );
        let huge = format!("https://example.com/{}", "a".repeat(MAX_EXTERNAL_URL_LEN));
        assert_eq!(validate_external_url(&huge), Err(UrlPolicyError::TooLong));
    }

    #[test]
    fn webview_navigation_only_allows_local_tauri_origins() {
        let local_tauri = Url::parse("tauri://localhost/index.html").unwrap();
        let win_tauri = Url::parse("http://tauri.localhost/index.html").unwrap();
        let https_tauri = Url::parse("https://tauri.localhost/index.html").unwrap();
        let dev_local = Url::parse("http://localhost:8080/#/chat").unwrap();
        let other_port = Url::parse("http://localhost:9999/").unwrap();
        let external = Url::parse("https://rapture.im/").unwrap();
        let file_url = Url::parse("file:///tmp/evil.html").unwrap();

        assert!(is_allowed_webview_navigation(&local_tauri, false));
        assert!(is_allowed_webview_navigation(&win_tauri, false));
        assert!(is_allowed_webview_navigation(&https_tauri, false));

        assert!(!is_allowed_webview_navigation(&dev_local, false));
        assert!(is_allowed_webview_navigation(&dev_local, true));
        assert!(!is_allowed_webview_navigation(&other_port, true));

        assert!(!is_allowed_webview_navigation(&external, false));
        assert!(!is_allowed_webview_navigation(&external, true));
        assert!(!is_allowed_webview_navigation(&file_url, true));
    }
}
