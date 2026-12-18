#!/usr/bin/env python3
"""Temporary HTTP reverse proxy to downloads.openwrt.org for offline router apk install."""

import http.server
import socketserver
import subprocess
import sys
import threading
import urllib.error
import urllib.request

UPSTREAM = "https://downloads.openwrt.org"


class ProxyHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self._proxy("GET")

    def do_HEAD(self):
        self._proxy("HEAD")

    def _proxy(self, method):
        url = UPSTREAM + self.path
        req = urllib.request.Request(url, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                self.send_response(resp.status)
                for k, v in resp.getheaders():
                    if k.lower() in ("content-length", "content-type", "last-modified", "etag"):
                        self.send_header(k, v)
                self.end_headers()
                if method == "GET":
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
        except urllib.error.HTTPError as e:
            self.send_response(e.code)
            self.end_headers()
        except Exception as e:
            sys.stderr.write(f"Proxy error for {url}: {e}\n")
            self.send_response(502)
            self.end_headers()

    def log_message(self, format, *args):
        sys.stderr.write(f"[proxy] {args[0]} {args[1]}\n")


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def main():
    with ReusableTCPServer(("127.0.0.1", 18080), ProxyHandler) as httpd:
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        remote_cmd = (
            "sed 's|https://downloads.openwrt.org|http://127.0.0.1:18080|g' "
            "/etc/apk/repositories.d/distfeeds.list > /tmp/local-repos.list && "
            "apk --repositories-file /tmp/local-repos.list update && "
            "apk --repositories-file /tmp/local-repos.list add "
            "kmod-usb-net-cdc-ether kmod-usb-net-rndis kmod-usb-serial-option "
            "usbutils picocom socat watchcat luci-app-watchcat; "
            "rc=$?; rm -f /tmp/local-repos.list; exit $rc"
        )
        proc = subprocess.run(
            ["ssh", "-R", "18080:127.0.0.1:18080", "we826", remote_cmd],
            check=False,
        )
        httpd.shutdown()
        sys.exit(proc.returncode)


if __name__ == "__main__":
    main()
