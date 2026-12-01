import http.server
import os
import socketserver
import threading
import pytest
from playwright.sync_api import sync_playwright


def _build_large_dom() -> bytes:
    parts = ["<!doctype html><html><body><main>"]
    for i in range(3000):
        hidden = ' style="display:none"' if i % 5 == 1 else ""
        if i % 10 == 0:
            parts.append(f'<div{hidden}><button id="b{i}">Action {i}</button></div>')
        else:
            parts.append(f"<div{hidden}><span>Item {i}</span></div>")
    parts.append('<button id="target">Target Submit</button><div id="late-host"></div></main></body></html>')
    return "".join(parts).encode("utf-8")


LARGE_HTML = _build_large_dom()


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/page":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(LARGE_HTML)
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass


@pytest.fixture(scope="session")
def base_url():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), _Handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}"
    httpd.shutdown()
    httpd.server_close()


@pytest.fixture(scope="session")
def browser():
    exec_path = os.environ.get("CHROMIUM_EXEC")
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=exec_path)
        yield b
        b.close()


@pytest.mark.parametrize("idx", range(20))
def test_python_e2e_flow(browser, base_url, idx):
    ctx = browser.new_context()
    try:
        page = ctx.new_page()
        page.goto(f"{base_url}/page", wait_until="domcontentloaded")
        btn = page.get_by_role("button", name="Target Submit")
        btn.click()
        btn.click()
        assert page.get_by_role("button").count() > 200
        page.evaluate(
            """() => setTimeout(() => {
                const d = document.createElement('div');
                d.id = 'done';
                d.textContent = 'ok';
                document.getElementById('late-host').appendChild(d);
            }, 280)"""
        )
        page.locator("#done").wait_for(state="visible")
    finally:
        ctx.close()
