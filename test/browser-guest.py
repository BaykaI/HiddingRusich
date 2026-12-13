#!/usr/bin/python3 -I
"""Unmetered test driver for Claude's streaming input and the actual sandboxed MCP server."""
import base64
import json
import re
from pathlib import Path
import subprocess
import sys
import time

terminal_id='bc06f268-b099-4434-bbd5-16b98d98daee'
chat_id='719c7ef7-bafa-41dd-814c-26576a08f2d3'
if sys.stdin.isatty():
    assert Path.cwd()==Path('/project')
    if '--resume' in sys.argv:
        assert sys.argv[sys.argv.index('--resume')+1]==chat_id and '--fork-session' in sys.argv
        print('RESUMED TERMINAL',flush=True)
    else:
        directory=Path.home()/'.claude/projects/-project'
        directory.mkdir(parents=True,exist_ok=True)
        record={'type':'user','cwd':'/project','sessionId':terminal_id,'message':{'content':'Ранее в терминале'}}
        (directory/(terminal_id+'.jsonl')).write_text(json.dumps(record)+'\n')
    print('PTY READY', flush=True)
    value=input()
    Path('/project/pty-result.txt').write_text(value)
    print('PTY DONE',flush=True)
    sys.exit()

if sys.argv[1:] == ['--version']:
    print('2.1.1 (Claude Code)')
    sys.exit()
if '-p' in sys.argv and '--no-session-persistence' in sys.argv:
    probe = json.loads(input())
    assert probe['type'] == 'control_request' and probe['request']['subtype'] == 'initialize'
    print(json.dumps({'type': 'control_response', 'response': {'request_id': probe['request_id'], 'subtype': 'success'}}))
    sys.exit()

if sys.argv[1:] == ['auth', 'status']:
    print('{"loggedIn":true,"authMethod":"api_key"}')
    sys.exit()

message = json.loads(input())['message']['content']
if message=='resume terminal conversation':
    assert '--fork-session' in sys.argv and sys.argv[sys.argv.index('--resume')+1]==terminal_id
    print(json.dumps({'type':'result','subtype':'success','session_id':chat_id,'result':'Контекст терминала получен'}),flush=True)
    sys.exit()
config = Path(sys.argv[sys.argv.index('--mcp-config') + 1])
servers = json.loads(config.read_text())['mcpServers']
if 'capture' in str(message):
    assert servers['demo']['headers']['Authorization']=='Bearer fixture-secret'
if 'second' in str(message):
    assert 'demo' not in servers
server = servers['rusich_browser']
with subprocess.Popen([server['command'], *server['args']], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
    def rpc(method, params=None):
        msg = dict(jsonrpc='2.0', id=1, method=method, params=params or {})
        print(json.dumps(msg), file=proc.stdin, flush=True)
        return json.loads(proc.stdout.readline())['result']

    def tool(name, **args):
        return rpc('tools/call', {'name': name, 'arguments': args})

    def act(action, **args):
        response = tool(action, **args)
        assert not response.get('isError'), (action, response)
        return json.loads(response['content'][0]['text'])

    assert rpc('initialize', {'protocolVersion': '2025-11-25'})['capabilities'] == {'tools': {}}
    assert {t['name'] for t in rpc('tools/list')['tools']} == {'open_url', 'read_tab', 'screenshot', 'click', 'fill', 'scroll','attach_files','download_file','list_tabs','switch_tab','close_tab','navigate','go_back','go_forward','reload','list_options','select_option','set_checked','press_key','drag','console_errors','start_recording','stop_recording'}
    if message in ('pinned-tab','other-dialog'):
        pinned=Path('/project/pinned-id.txt').read_text()
        if message=='pinned-tab':
            assert [tab['tabId'] for tab in act('list_tabs')['tabs']]==[pinned]
            assert act('read_tab')['tabId']==pinned
        else:
            assert act('list_tabs')['tabs']==[]
            assert tool('read_tab').get('isError')
            for name in ('switch_tab','close_tab'):
                assert tool(name,tabId=pinned).get('isError')
        proc.stdin.close()
        print(json.dumps({'type':'result','subtype':'success','result':'Verified '+message}), flush=True)
        sys.exit()
    assert act('list_tabs')['tabs']==[]
    assert tool('read_tab').get('isError'), 'Found a tab outside the current project'
    navigation = ('navigate', 'go_back', 'go_forward', 'reload')
    def assert_unavailable(tab_id, address):
        for action in navigation:
            args = {'url': address} if action == 'navigate' else {}
            assert tool(action, tabId=tab_id, **args).get('isError'), (action, tab_id)
    assert_unavailable('missing', 'https://example.com/')
    if 'second' not in str(message):
        assert tool('open_url', url='file:///etc/passwd').get('isError')
        live = 'live' in str(message)
        url = 'https://example.com/' if live else 'https://browser.example.test/article'
        opened = tool('open_url', url=url)
        assert not opened.get('isError'), opened
        page = json.loads(tool('read_tab')['content'][0]['text'])
        assert page['url'] == url and page['title']
        first=page['tabId']
        assert act('list_tabs')['tabs']==[dict(tabId=first,title=page['title'],url=url,active=True,loading=False,canGoBack=False,canGoForward=False)]
        def wait_page(check):
            until = time.monotonic()+12
            while time.monotonic()<until:
                latest=act('read_tab')
                if check(latest):return latest
                time.sleep(.1)
            raise AssertionError(('page condition timed out',latest.get('downloads'),latest['text'][:320],latest.get('fileChooser')))
        if live:
            second=act('open_url',url=url+'#tab-check')['tabId']
            assert [t['tabId'] for t in act('list_tabs')['tabs']]==[first,second]
            dest=url+'?rusich-nav=1'
            reached=act('navigate',tabId=second,url=dest)
            assert reached['url']==dest and reached['tabId']==second and reached['canGoBack']
            assert act('go_back',tabId=second)['url']==url+'#tab-check'
            assert act('go_forward',tabId=second)['url']==dest
            assert act('reload',tabId=second)['url']==dest
            assert act('switch_tab',tabId=first)['active']
            assert act('close_tab',tabId=second)['activeTabId']==first
            assert 'documentation' in page['text'].lower() and len(page['text']) > 40
            public_file=act('download_file',page=page['page'],url='https://downloads.claude.ai/claude-code-releases/stable')
            report=wait_page(lambda p:any(d['id']==public_file['id'] and d['state']=='saved' for d in p['downloads']))
            saved=next(d['path'] for d in report['downloads'] if d['id']==public_file['id'])
            assert re.fullmatch(r'\d+\.\d+\.\d+', (Path('/project')/saved).read_text().strip())
        else:
            form=act('open_url',url='https://browser.example.test/form')['tabId']
            fields={c['name']:c for c in act('read_tab')['controls']}
            city=fields['Город']
            assert city['options'][1]['disabled'] and tool('select_option',target=city['target'],option=city['options'][1]['option']).get('isError')
            more=act('list_options',target=city['target'],offset=city['nextOptionOffset'])
            last=act('list_options',target=city['target'],offset=more['nextOptionOffset'])['options'][-1]
            assert act('select_option',target=city['target'],option=last['option'])=={'label':'Город 59','selected':True,'changed':True}
            days=fields['Дни']
            assert tool('select_option',target=days['target'],option=last['option']).get('isError')
            assert act('select_option',target=days['target'],option=days['options'][1]['option'])['selected']
            assert not act('select_option',target=days['target'],option=days['options'][0]['option'],selected=False)['selected']
            partial=fields['Частичный']
            assert partial['checked']=='mixed'
            assert act('set_checked',target=partial['target'],checked=False)==dict(checked=False,changed=True)
            target=fields['Согласие']['target']
            for checked,changed in [(True,True),(True,False),(False,True),(False,False)]:
                assert act('set_checked',target=target,checked=checked)=={'checked':checked,'changed':changed}
            assert tool('press_key',target=target,key='Unsupported').get('isError')
            act('press_key',target=target,key='Escape')
            act('press_key',target=target,key='Tab')
            assert next(c for c in act('read_tab')['controls'] if c.get('focused'))['name']=='Имя'
            act('fill',target=fields['Имя']['target'],text='Иван')
            act('press_key',target=fields['Имя']['target'],key='Enter')
            wait_page(lambda p:'59|1|2|false|Иван' in p['text'])
            assert act('close_tab',tabId=form)['activeTabId']==first
            assert tool('press_key',target=target,key='Enter').get('isError')
            if Path('/project/request-cst.cst').is_file():
                requested=subprocess.run(['rusich-cst','request-cst.cst'],capture_output=True,text=True,timeout=45)
                assert requested.returncode==1 and 'отменён' in requested.stdout, (requested.stdout,requested.stderr)
            assert 'Article text' in page['text'] and 'PRIVATE' not in page['text'] and page['nextOffset'] == 24000
            tail = json.loads(tool('read_tab', offset=page['nextOffset'])['content'][0]['text'])
            assert tail['text'].endswith('The end') and tail['nextOffset'] is None
            controls = {c['name']: c['target'] for c in page['controls']}
            act('click',target=controls['Новая страница'])
            for _ in range(120):
                popups=[t for t in act('list_tabs')['tabs'] if t['url'].endswith('/popup') and not t['loading']]
                if popups:break
                time.sleep(.1)
            assert len(popups)==1 and popups[0]['active']
            assert act('close_tab',tabId=popups[0]['tabId'])['activeTabId']==first
            source = 'данные/пример.bin'
            field = controls['Материалы']
            for outside in ['../outside.txt','C:/Windows/win.ini','away/outside.txt','hard.txt','пустой.txt:stream','данные']:
                assert tool('attach_files', target=field, paths=[outside]).get('isError'), outside
            assert act('attach_files',target=field,paths=[source,'пустой.txt'])['attached'] == [source,'пустой.txt']
            wait_page(lambda p:'пример.bin=0,255,42,10|пустой.txt=' in p['text'])
            act('click',target=controls['Выбрать вложение'])
            chooser=wait_page(lambda p:p.get('fileChooser'))['fileChooser']['target']
            assert tool('attach_files',target=chooser,paths=[source,source]).get('isError')
            act('attach_files',target=chooser,paths=[source])
            assert tool('attach_files',target=chooser,paths=[source]).get('isError')
            act('click',target=controls['Скачать результат'])
            wait_page(lambda p:any(d.get('path')=='итог (1).bin' and d['state']=='saved' for d in p['downloads']))
            assert Path('/project/итог.bin').read_text()=='original'
            assert Path('/project/итог (1).bin').read_bytes()==bytes([0,255,42,10])
            assert tool('download_file',page=page['page'],url='file:///etc/passwd').get('isError')
            direct=act('download_file',page=page['page'],url='http://files.example.test/result')
            wait_page(lambda p:any(d['id']==direct['id'] and d.get('path')=='via-proxy.bin' and d['state']=='saved' for d in p['downloads']))
            assert Path('/project/via-proxy.bin').read_bytes()==bytes([1,0,254])
            pending=act('download_file',page=page['page'],url='http://files.example.test/slow')
            wait_page(lambda p:any(d['id']==pending['id'] and d['state']=='downloading' for d in p['downloads']))
            assert 'Недоступно' not in controls and 'Скрыта' not in controls and 'Нижняя кнопка' not in controls, controls
            assert act('start_recording')['recording']
            assert act('fill', target=controls['Заметка'], text='Текст «Привет»')['filled']
            assert act('fill', target=controls['Редактор'], text='Замена')['filled']
            assert act('click', target=controls['Записать'])['releasedOnTarget']
            clip=act('stop_recording')
            assert clip['frames']>=2 and Path('/project',clip['path']).read_bytes().startswith(b'GIF89a')
            updated = act('read_tab')
            assert 'Записано: Текст «Привет»' in updated['text'] and 'Замена' in updated['text'], updated['text'][:250]
            assert tool('click', target=controls['Записать']).get('isError')
            assert tool('scroll', page='0'*32, deltaY=240).get('isError')
            assert act('scroll', page=page['page'], target=controls['Внутри списка'], deltaY=120)['moved'] == 120
            assert act('scroll', page=page['page'], deltaY=10000)['moved'] > 0
            bottom = act('read_tab')
            assert 'Нижняя кнопка' in [item['name'] for item in bottom['controls']]
            assert tool('fill', target=controls['Заметка'], text='wrong').get('isError')
            assert act('scroll', page=page['page'], deltaY=-10000)['atStart']
            top = act('read_tab')
            section = next(c for c in top['controls'] if c['name']=='Сменить раздел')
            act('click', target=section['target'])
            assert tool('fill', target=controls['Заметка'], text='wrong').get('isError')
            assert act('read_tab')['page'] != page['page']
            previous=act('go_back',tabId=first)
            assert previous['url']==url and previous['canGoForward']
            assert act('go_forward',tabId=first)['url']==url+'#updated'
            assert act('read_tab')['page']!=page['page']
            another = act('open_url', url=url+'?second')
            assert another['url'].endswith('?second')
            assert tool('fill', target=controls['Заметка'], text='wrong').get('isError')
            second=another['tabId']
            assert not another['canGoBack'] and not another['canGoForward']
            for action in ('go_back','go_forward'):
                assert tool(action,tabId=second).get('isError')
            assert_unavailable(first, url+'?wrong')
            for invalid in ('file:///etc/passwd','http://localhost/','https://user:password@example.com/'):
                assert tool('navigate',tabId=second,url=invalid).get('isError')
            chapter=url+'?chapter'
            print(json.dumps({'type':'control_request','request_id':'test-navigate','request':{
                'subtype':'can_use_tool','tool_name':'mcp__rusich_browser__navigate','input':{'tabId':second,'url':chapter}}}),flush=True)
            decision=json.loads(input())['response']
            assert decision['request_id']=='test-navigate' and decision['response']['behavior']=='allow'
            reached=act('navigate',tabId=second,url=chapter)
            assert reached['tabId']==second and reached['url']==chapter and reached['active'] and not reached['loading'], reached
            assert reached['canGoBack'] and not reached['canGoForward']
            before=act('read_tab')
            assert before['title']=='Глава' and before['canGoBack']
            refreshed=act('reload',tabId=second)
            after=act('read_tab')
            assert refreshed['url']==chapter and after['text']!=before['text'] and after['page']!=before['page']
            assert tool('fill',target=before['controls'][0]['target'],text='устарело').get('isError')
            assert act('go_back',tabId=second)['url']==url+'?second'
            assert act('go_forward',tabId=second)['url']==chapter
            assert act('go_back',tabId=second)['url']==url+'?second'
            redirected=act('navigate',tabId=second,url='http://files.example.test/redirect')
            assert redirected['url']=='http://files.example.test/final' and not redirected['canGoForward']
            assert act('read_tab')['title']=='Final'
            final=redirected['url']
            assert act('navigate',tabId=second,url=final+'#details')['url']==final+'#details'
            assert act('go_back',tabId=second)['url']==final
            assert act('go_back',tabId=second)['url']==url+'?second'
            assert [t['tabId'] for t in act('list_tabs')['tabs']]==[first,second]
            same=act('open_url',url=url+'?second')['tabId']
            tabs=act('list_tabs')['tabs']
            assert [t['tabId'] for t in tabs]==[first,second,same]
            assert tabs[1]['url']==tabs[2]['url'] and [t['active'] for t in tabs]==[False,False,True]
            assert act('switch_tab',tabId=first)['active']
            restored=act('read_tab')
            assert restored['tabId']==first and restored['url'].endswith('#updated') and 'Записано: Текст «Привет»' in restored['text']
            assert act('close_tab',tabId=same)=={'closedTabId':same,'activeTabId':first}
            assert tool('switch_tab',tabId=same).get('isError') and tool('close_tab',tabId=same).get('isError')
            assert act('switch_tab',tabId=second)['active']
            third=act('open_url',url=url+'?third')['tabId']
            print(json.dumps({'type':'control_request','request_id':'test-close',
                'request':{'subtype':'can_use_tool','tool_name':'mcp__rusich_browser__close_tab','input':{'tabId':third}}}),flush=True)
            decision=json.loads(input())['response']
            assert decision['request_id']=='test-close' and decision['response']['behavior']=='allow'
            assert act('close_tab',tabId=third)['activeTabId']==second
            guarded=act('open_url',url=url+'?guard')['tabId']
            button=next(c['target'] for c in act('read_tab')['controls'] if c['name']=='Изменить форму')
            act('click',target=button)
            for action in ('navigate','reload'):
                args={'url':url+'?discard'} if action=='navigate' else {}
                assert tool(action,tabId=guarded,**args).get('isError'), ('unload veto was ignored',action)
                assert act('read_tab')['url']==url+'?guard'
            button=next(c['target'] for c in act('read_tab')['controls'] if c['name']=='Изменить форму')
            assert tool('close_tab',tabId=guarded).get('isError'), 'unload veto was ignored'
            assert act('read_tab')['tabId']==guarded
            act('click',target=button)
            assert act('close_tab',tabId=guarded)['activeTabId']==second
            assert act('read_tab')['tabId']==second
            failed=act('open_url',url=url+'?failure')['tabId']
            assert tool('navigate',tabId=failed,url='http://files.example.test/interrupted').get('isError')
            assert act('list_tabs')['tabs'][-1]['tabId']==failed
            assert act('close_tab',tabId=failed)['activeTabId']==second
        captured = tool('screenshot')
        assert not captured.get('isError'), captured
        image = captured['content'][1]
        assert image['mimeType'] == 'image/jpeg' and base64.b64decode(image['data']).startswith(bytes.fromhex('ffd8ff'))
        for _ in range(220):
            if Path('/project/continue').exists(): break
            time.sleep(.15)
        else: raise AssertionError('Inline image unavailable during the turn')
        if not live:
            assert act('read_tab')['tabId']==first, 'manual tab selection did not reach MCP'
            assert [t['tabId'] for t in act('list_tabs')['tabs']]==[first], 'manual close did not reach MCP'
    else:
        foreign=Path('/project/foreign-id.txt').read_text()
        mine=act('open_url',url='https://other.example.test/')['tabId']
        assert [t['tabId'] for t in act('list_tabs')['tabs']]==[mine]
        assert_unavailable(foreign, 'https://other.example.test/foreign')
        for action in ['switch_tab','close_tab']:
            assert tool(action,tabId=foreign).get('isError'), 'cross-project tab access'
        assert act('close_tab',tabId=mine)['activeTabId'] is None
        assert act('list_tabs')['tabs']==[] and tool('read_tab').get('isError')
        fresh=act('open_url',url='https://other.example.test/')['tabId']
        assert fresh!=mine and act('close_tab',tabId=fresh)['activeTabId'] is None
    proc.stdin.close()
print(json.dumps({'type':'result','subtype':'success','result':'Verified project browser'}), flush=True)
