"""Read Claude transcripts from one Rusich profile without following guest-created links."""
import contextlib
import json
import os
import re
import stat
import sys
from pathlib import Path

UUID = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}')
MAX_BYTES = 12 * 1024 * 1024
DIR = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
TOOLS = {'Read':'Чтение файла', 'Write':'Запись файла', 'Edit':'Правка файла', 'MultiEdit':'Правка файлов',
         'NotebookEdit':'Правка блокнота', 'Bash':'Команда', 'Grep':'Поиск текста', 'Glob':'Поиск файлов'}

def image_blocks(blocks):
    if not isinstance(blocks, list):
        return []
    images = []
    for block in blocks:
        if not isinstance(block, dict) or block.get('type') != 'image':
            continue
        src = block.get('source', block)
        if not isinstance(src, dict) or (src is not block and src.get('type') != 'base64'):
            continue
        mime = src.get('media_type') or src.get('mimeType')
        data = src.get('data')
        if mime not in ('image/png','image/jpeg','image/webp','image/gif') or not isinstance(data, str):
            continue
        if 0 < len(data) <= 8 * 1024 * 1024 and re.fullmatch(r'[a-zA-Z0-9+/]+=*', data):
            images.append({'type':'image', 'source':{'type':'base64', 'data':data, 'media_type':mime}})
        if len(images) == 8:
            break
    return images

def tool_message(block):
    name = block.get('name')
    if not isinstance(name, str) or not name:
        name = 'Инструмент'
    args = block.get('input')
    if not isinstance(args, dict):
        args = {}
    detail = next((args[k] for k in ('file_path','notebook_path','description','command','pattern','url')
                   if isinstance(args.get(k), str)), '')
    label = TOOLS.get(name, name[:120])
    item = {'role':'Действие', 'text':label + (' · ' + detail[:320] if detail else ''), 'status':'Нет результата'}
    if name in ('Read','Write','Edit','MultiEdit','NotebookEdit'):
        item['target'] = detail[:4096]
    return item

def messages(data, session):
    result = []
    tools = {}
    for line in data.splitlines():
        try:
            row = json.loads(line)
            if not isinstance(row, dict) or row.get('sessionId') != session or row.get('isSidechain') or row.get('isMeta'):
                continue
            role = row.get('type')
            cwd = row.get('cwd', '/project')
            if role not in ('user', 'assistant') or not isinstance(cwd, str) or (cwd != '/project' and not cwd.startswith('/project/')) or '..' in cwd.split('/'):
                continue
            content = row['message']['content']
            if isinstance(content, str):
                content = [{'type':'text', 'text':content}]
            if not isinstance(content, list):
                continue
            message = None
            for block in content:
                if not isinstance(block, dict):
                    continue
                kind = block.get('type')
                if kind == 'tool_use' and role == 'assistant':
                    message = None
                    key = block.get('id')
                    item = tool_message(block)
                    if isinstance(key, str) and key:
                        tools[key] = item
                    result.append(item)
                elif kind == 'tool_result' and role == 'user':
                    message = None
                    key = block.get('tool_use_id')
                    item = tools.pop(key, None) if isinstance(key, str) else None
                    if item is None:
                        item = {'role':'Действие','text':'Результат инструмента'}
                        result.append(item)
                    item['status'] = 'Ошибка' if block.get('is_error') else 'Завершено'
                    images = image_blocks(block.get('content'))
                    if images:
                        item['imageBlocks'] = images
                elif kind in ('text', 'image'):
                    images = image_blocks([block]) if kind == 'image' else []
                    text = block.get('text') if kind == 'text' else ''
                    if not images and (not isinstance(text, str) or not text.strip()):
                        continue
                    if message is None:
                        message = {'role': 'Вы' if role == 'user' else 'Claude', 'text':''}
                        result.append(message)
                    if images:
                        message.setdefault('imageBlocks', []).extend(images)
                    elif len(message['text']) < 96000:
                        message['text'] = (message['text'] + ('\n' if message['text'] else '') + text)[:96000]
        except (ValueError, KeyError, TypeError, RecursionError, AttributeError):
            continue
    return result

def file_revision(info):
    return f'{info.st_ino}-{info.st_size}-{info.st_mtime_ns}'

def read_file(directory, name, size, tail=False, previous=None):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError('Ожидался файл истории.')
        revision = file_revision(info)
        if revision == previous:
            return None, False, revision
        clipped = tail and info.st_size > size
        if clipped:
            stream.seek(-size, 2)
            stream.readline(size)
        return stream.read(size), clipped, revision

def inspect(directory, session, previous=None):
    if session:
        if not UUID.fullmatch(session):
            raise ValueError('Неизвестный сеанс.')
        data, clipped, revision = read_file(directory, session + '.jsonl', MAX_BYTES, tail=True, previous=previous)
        if data is None:
            return {'revision':revision}
        rows = messages(data, session)
        if clipped or len(rows) > 160:
            rows = [{'role':'Система','text':'Показан конец переписки. Claude Code продолжит с сохранённым контекстом.'}] + rows[-160:]
        return rows if previous is None else {'revision':revision,'rows':rows}
    records = []
    with os.scandir(directory) as entries:
        for entry in entries:
            name = entry.name
            if not name.endswith('.jsonl') or not UUID.fullmatch(name[:-6]):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    records.append((info.st_mtime, name))
            except FileNotFoundError:
                continue
    sessions = []
    for stamp, name in sorted(records, reverse=True)[:100]:
        try:
            data, _, revision = read_file(directory, name, 65536)
            rows = messages(data, name[:-6])
            if not rows and len(data) < 65536:
                continue
            title = next((r['text'][:90].strip() for r in rows if r['role'] == 'Вы' and r['text']), '')
            sessions.append({'session':name[:-6], 'title':title or 'Сеанс Claude Code', 'time':int(stamp * 1000),
                             'revision':revision})
        except (OSError, ValueError):
            continue
    return sessions

def run(profile, session, previous=None):
    if not re.fullmatch('[a-f0-9]{64}', profile):
        raise ValueError('Неизвестный проект.')
    with contextlib.ExitStack() as stack:
        directory = os.open(Path.home(), DIR)
        stack.callback(os.close, directory)
        for part in ['.local','share','rusich','projects',profile,'home','.claude','projects','-project']:
            try:
                directory = os.open(part, DIR, dir_fd=directory)
            except FileNotFoundError:
                if session: raise ValueError('История проекта недоступна.')
                return []
            stack.callback(os.close, directory)
        return inspect(directory, session, previous)

if __name__ == '__main__':
    print(json.dumps(run(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else '',
                         sys.argv[3] if len(sys.argv) > 3 else None), ensure_ascii=False))
