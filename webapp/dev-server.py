"""Multi-threaded local dev server with clean-URL SPA routing, caching, and custom 404."""
import functools
import http.server
import os
import socketserver
from urllib.parse import urlsplit

APP_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")
PORT = 5500
SPA_ROUTES = {
    "/",
    "/login",
    "/forms",
    "/forms/builder",
    "/tasks",
    "/reports",
    "/reports/format",
    "/reports/create",
    "/users",
    "/no-access",
}


class SpaHandler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Quiet logging to avoid console I/O stalls on Windows
        return

    def end_headers(self):
        # Cache static assets briefly so browser doesn't re-request on every nav
        path = urlsplit(self.path).path
        if path.endswith((".css", ".js", ".svg", ".png", ".jpg", ".webp")):
            self.send_header("Cache-Control", "public, max-age=60")
        elif path.endswith(".html") or path in SPA_ROUTES:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path.rstrip("/") or "/"
        fs_path = os.path.normpath(os.path.join(APP_DIR, path.lstrip("/")))
        if fs_path.startswith(APP_DIR) and os.path.isfile(fs_path):
            return super().do_GET()

        if path in SPA_ROUTES:
            self.path = "/index.html"
            return super().do_GET()

        not_found_path = os.path.join(APP_DIR, "404.html")
        if os.path.isfile(not_found_path):
            with open(not_found_path, "rb") as f:
                data = f.read()
            self.send_response(404)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        return super().do_GET()


if __name__ == "__main__":
    handler = functools.partial(SpaHandler, directory=APP_DIR)
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(("127.0.0.1", PORT), handler) as httpd:
        httpd.daemon_threads = True
        print(f"Serving Team Operations Portal (threaded) at http://127.0.0.1:{PORT}")
        httpd.serve_forever()
