"""Loopback-only HTTPS fixture proxy. No authentication bypass or production use."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.client import HTTPConnection
import ssl
import sys
from threading import Thread


def start_proxy(port, backend_port, certificate, key, marker):
    class Handler(BaseHTTPRequestHandler):
        # Keep connections open: closing after every file made the browser lose some of them on a busy page.
        protocol_version = 'HTTP/1.1'
        timeout = 60

        def proxy(self):
            length = int(self.headers.get('Content-Length', '0'))
            if length > 1000000:
                self.send_error(413)
                return
            body = self.rfile.read(length) if length else None
            headers = {k: v for k, v in self.headers.items()
                       if k.lower() not in {'connection', 'transfer-encoding', 'x-alwp-fixture-https'}}
            headers['X-Alwp-Fixture-Https'] = marker
            connection = HTTPConnection('127.0.0.1', backend_port, timeout=30)
            try:
                connection.request(self.command, self.path, body=body, headers=headers)
                response = connection.getresponse()
                payload = response.read()
                self.send_response(response.status)
                for name, value in response.getheaders():
                    if name.lower() not in {'connection', 'transfer-encoding', 'content-length', 'server', 'date'}:
                        self.send_header(name, value)
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                if self.command != 'HEAD':
                    try:
                        self.wfile.write(payload)
                    except (BrokenPipeError, ConnectionResetError):
                        pass
            finally:
                connection.close()

        do_GET = proxy
        do_POST = proxy
        do_HEAD = proxy

        def log_message(self, *_):
            # Do not log authorization codes, state, cookies or POST bodies.
            pass

    class Server(ThreadingHTTPServer):
        request_queue_size = 128

        def handle_error(self, request, client_address):
            # A browser that leaves a page drops its connections; other faults still show their traceback.
            if not isinstance(sys.exception(), (ConnectionError, TimeoutError, ssl.SSLError)):
                super().handle_error(request, client_address)

    server = Server(('127.0.0.1', port), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(certificate, key)
    # The handshake runs in each connection's own thread. In the accept loop, one silent connection blocks all others.
    server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    Thread(target=server.serve_forever, daemon=True).start()
    return server
