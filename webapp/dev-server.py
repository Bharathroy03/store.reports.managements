"""Local dev server with clean-URL SPA routing and custom 404 page."""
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
    def do_GET(self):
        path = urlsplit(self.path).path.rstrip("/") or "/"
        # Check if request maps to an actual static file inside APP_DIR
        fs_path = os.path.normpath(os.path.join(APP_DIR, path.lstrip("/")))
        if fs_path.startswith(APP_DIR) and os.path.isfile(fs_path):
            return super().do_GET()

        if path in SPA_ROUTES:
            self.path = "/index.html"
            return super().do_GET()

        # Serve custom 404.html with proper 404 status code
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
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", PORT), handler) as httpd:
        print(f"Serving Team Operations Portal at http://127.0.0.1:{PORT}")
        httpd.serve_forever()
