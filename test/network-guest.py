#!/usr/bin/python3 -I
"""Fixture Claude Code client. Receive a partial response over the real WSL relay."""
import http.client
import json
import sys
import urllib.request


def emit(**event):
    print(json.dumps(event), flush=True)


if sys.argv[1:] == ['--version']:
    print('2.1.1 (Claude Code)')
    sys.exit()
if '-p' in sys.argv and '--no-session-persistence' in sys.argv:
    probe = json.loads(input())
    assert probe['type'] == 'control_request' and probe['request']['subtype'] == 'initialize'
    print(json.dumps({'type': 'control_response', 'response': {'request_id': probe['request_id'], 'subtype': 'success'}}))
    sys.exit()

if sys.argv[1:] == ['auth', 'status']:
    emit(loggedIn=True, authMethod='api_key', email='fixture@example.test')
    sys.exit(0)

prompt = json.loads(input())['message']['content']
assert prompt in ('proxy', 'vpn', 'restored')
try:
    with urllib.request.urlopen('http://model.test/' + prompt, timeout=30) as reply:
        message = reply.readline().decode().strip()
        emit(type='stream_event', event={'type': 'message_start', 'message': {'id': 'test'}})
        emit(type='stream_event', event={'type': 'content_block_delta', 'index': 0,
                                        'delta': {'type': 'text_delta', 'text': message}})
        reply.read()
except (http.client.HTTPException, OSError):
    emit(type='result', is_error=True, subtype='error', result='Interrupted fixture response')
else:
    emit(type='result', subtype='success', result='Finished fixture response')
