#!/usr/bin/env python3
"""Check the built marketing image over HTTP using a non-JavaScript crawler."""

import json
import struct
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree

ORIGIN = "https://rapture.im"
OPTIONS = {"User-Agent": "TelegramBot (like TwitterBot)"}


class Page(HTMLParser):
    def __init__(self, content):
        super().__init__()
        self.meta = {}
        self.canonical = []
        self.links = set()
        self.stylesheets = []
        self.title = ""
        self.in_title = False
        self.icons = []
        self.feed(content.decode())

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        href = attrs.get("href")
        rel = (attrs.get("rel") or "").lower().split()
        if tag == "title":
            self.in_title = True
        if tag == "meta" and ("property" in attrs or "name" in attrs):
            self.meta[attrs.get("property") or attrs["name"]] = attrs.get("content")
        if tag == "link" and "canonical" in rel:
            self.canonical.append(href)
        if tag == "link" and "stylesheet" in rel and href:
            self.stylesheets.append(href)
        if tag == "link" and "icon" in rel and href:
            self.icons.append(href)
        if tag == "a" and href:
            self.links.add(href)

    def handle_endtag(self, tag):
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data


def check(base_url):
    base_site = urlsplit(base_url)

    def get(path, content_type):
        url = base_url + path
        with urlopen(Request(url, headers=OPTIONS), timeout=15) as response:
            assert response.status == 200 and response.url == url, path
            assert response.headers.get_content_type() == content_type, path
            return response.read()

    homepage = Page(get("/", "text/html"))
    assert homepage.canonical == [ORIGIN + "/"], homepage.canonical
    image_url = ORIGIN + "/rapture-social-card.png"
    for name, expected in {
        "og:type": "website",
        "og:url": ORIGIN + "/",
        "og:image": image_url,
        "og:image:type": "image/png",
        "og:image:width": "1200",
        "og:image:height": "630",
        "twitter:card": "summary_large_image",
        "twitter:image": image_url,
    }.items():
        assert homepage.meta.get(name) == expected, name
    for name in ("title", "description", "image:alt"):
        assert homepage.meta["og:" + name] == homepage.meta["twitter:" + name], name

    image = get(urlsplit(image_url).path, "image/png")
    assert image[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", image[:16]
    assert struct.unpack(">II", image[16:24]) == (1200, 630)
    print("Homepage canonical, Open Graph, X card and public 1200 × 630 PNG verified")

    robots = get("/robots.txt", "text/plain").decode().splitlines()
    assert {"User-agent: *", "Allow: /", f"Sitemap: {ORIGIN}/sitemap.xml"} <= set(robots)
    assert not any(line.startswith("Disallow:") for line in robots)
    sitemap = ElementTree.fromstring(get("/sitemap.xml", "text/xml"))
    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    urls = [location.text for location in sitemap.findall("sm:url/sm:loc", ns)]
    repo_root = Path(__file__).resolve().parents[1]
    docs_source = repo_root / "packages/docs"
    docs = set()
    for page in docs_source.rglob("*.md"):
        relative = page.relative_to(docs_source)
        if relative.parts[0] not in (".vitepress", "public", "node_modules"):
            route = relative.with_suffix("").as_posix()
            if page.name == "index.md":
                route = route.removesuffix("index")
            docs.add("/docs/" + route)
    assert len(urls) == len(set(urls)), "Duplicate sitemap URLs"
    assert set(urls) == {ORIGIN + path for path in docs | {"/"}}, urls

    expected_copy = {
        "/docs/": b"High-Assurance Protocol Documentation",
        "/docs/guide/introduction": b"Developer Guide",
        "/docs/protocol/cashweb-spec": b"Cashweb Protocol Specification Overview",
        "/docs/protocol/cashweb-full-spec": b"All path components below the seed separation point MUST be hardened.",
        "/docs/cbor/spec": b"Deterministic CBOR",
        "/docs/sdks/cashweb": b"Client SDK for Relays, Direct Messaging, and Directory Registry",
    }
    assert set(expected_copy) | {"https://app.rapture.im/", "/privacy", "/support"} <= homepage.links
    for legal_path, expected_snippet in {
        "/privacy": b"support@chancellor.dev",
        "/support": b"support@chancellor.dev",
    }.items():
        legal_body = get(legal_path, "text/html")
        legal_page = Page(legal_body)
        assert legal_page.canonical == [ORIGIN + legal_path], (legal_path, legal_page.canonical)
        assert expected_snippet in legal_body, legal_path
    print("Privacy and support pages verified")
    for path in sorted(docs):
        body = get(path, "text/html")
        page = Page(body)
        assert page.canonical == [ORIGIN + path], (path, page.canonical)
        assert b'id="VPContent"' in body, path
        assert b"Rapture Docs" in body, path
        assert page.icons == ["/docs/brand-logo.png"], (path, page.icons)
        if path in expected_copy:
            assert expected_copy[path] in body, path
        if path == "/docs/":
            assert page.title == "Rapture & CashWeb", page.title
            assert b"Rapture &amp; CashWeb" in body
            assert "/docs/protocol/dns-routing" in page.links
            assert "/docs/sdks/frank-codec" in page.links
            assets = [urlsplit(urljoin(base_url + path, href)) for href in page.stylesheets]
            local_docs_css = [
                asset
                for asset in assets
                if (asset.scheme, asset.netloc) == (base_site.scheme, base_site.netloc)
                and asset.path.startswith("/docs/assets/")
            ]
            assert local_docs_css, f"No local docs stylesheet in {page.stylesheets}"
            for asset in local_docs_css:
                request_path = asset._replace(scheme="", netloc="", fragment="").geturl()
                assert get(request_path, "text/css"), f"Empty stylesheet {request_path}"
        if path == "/docs/guide/introduction":
            assert page.title == "Rapture & CashWeb Developer Guide", page.title
        if path == "/docs/protocol/cashweb-spec":
            assert "/docs/protocol/cashweb-full-spec" in page.links
        if path == "/docs/protocol/cashweb-full-spec":
            repo = "https://github.com/givelotus/rapture"
            assert f"{repo}/blob/main/docs/protocol/cbor/README.md#9-validation-order" in page.links
            assert f"{repo}/tree/main/docs/protocol/cbor/" in page.links
    print(f"Robots and sitemap verified. All {len(docs)} VitePress pages return direct 200 with canonical URLs")
    rapture_icon = repo_root / "app/src/assets/brand-rapture/icon-32.png"
    assert get("/docs/brand-logo.png", "image/png") == rapture_icon.read_bytes()

    try:
        get("/docs/__missing__", "text/html")
    except HTTPError as error:
        assert error.code == 404, error.code
    else:
        raise AssertionError("Missing docs returned success")

    discovery = json.loads(get("/.well-known/cashweb.json", "application/json"))
    assert discovery["version"] == 1 and discovery["relay"] == "https://relay.rapture.im", discovery
    handle_url = base_url + "/.well-known/handle.json"
    with urlopen(Request(handle_url, headers=OPTIONS), timeout=15) as response:
        assert response.status == 200 and response.url == handle_url, "/.well-known/handle.json"
        assert response.headers.get_content_type() == "application/json", "/.well-known/handle.json"
        assert response.headers.get("Access-Control-Allow-Origin") == "*", response.headers
        assert response.headers.get("Cache-Control") == "public, max-age=3600", response.headers
        handle_discovery = json.loads(response.read())
    assert (
        handle_discovery["version"] == 1
        and handle_discovery["directory"] == "https://relay.rapture.im"
        and handle_discovery["relay"] == "https://relay.rapture.im"
    ), handle_discovery
    print("Public Open Handle & CashWeb discovery, app link and missing-doc 404 verified")


if __name__ == "__main__":
    check(sys.argv[1].rstrip("/"))
