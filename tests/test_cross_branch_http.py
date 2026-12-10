import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from tests.test_backend import PNG


def test_frontend_transport_through_real_backend(tmp_path):
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is required for the cross-branch HTTP test")
    root = Path(__file__).resolve().parents[1]
    image = tmp_path / "page.png"
    image.write_bytes(PNG)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with (tmp_path / 'server.log').open('w') as log:
        process = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'tests.integration_app:app',
            '--host', '127.0.0.1', '--port', str(port)], cwd=root, stdout=log, stderr=log)
        try:
            base = f"http://127.0.0.1:{port}"
            for _ in range(100):
                try:
                    with urllib.request.urlopen(base + '/health', timeout=1):
                        break
                except OSError:
                    assert process.poll() is None, "Test server failed to start"
                    time.sleep(0.1)
            else:
                pytest.fail('Test server startup timeout')
            result = subprocess.run([node, 'frontend/tests/backend.integration.mjs', base, str(image)],
                                    cwd=root, capture_output=True, text=True, timeout=25)
            assert result.returncode == 0, result.stdout + result.stderr
        finally:
            process.terminate()
            process.wait(timeout=10)
