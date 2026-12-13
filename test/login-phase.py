"""Only fixed status categories may leave the login helper."""
import asyncio
import runpy
from pathlib import Path

classify = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'native' / 'login.py'))['classify_output']

async def check():
    for message, code in [
        (b'Login failed: Request failed with status code 403', 35),
        (b'HTTP 429', 38), (b'Error: invalid_grant', 34),
        (b'connect ECONNREFUSED', 36), (b'EACCES', 37),
        (b'Open https://example.test/authorize?code=403&state=ANY', 1),
        (b'Other error', 1)
    ]:
        stream = asyncio.StreamReader()
        stream.feed_data(b'x' * (4096 - len(message) + 2))
        stream.feed_data(message)
        stream.feed_eof()
        assert await classify(stream) == code
    print('PASS CLI error classification, split messages, no URL or code returned')

asyncio.run(check())
