"""Connect the private coach API to the single configured Google calendar."""

import base64
from datetime import date, datetime, time, timedelta, timezone
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import re
from threading import Lock
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo


BELGRADE = ZoneInfo('Europe/Belgrade')
SCOPES = ['https://www.googleapis.com/auth/calendar.events']
EVENT_FIELDS = 'id,summary,start,end,location,status,extendedProperties,recurringEventId,recurrence,attendees(self),etag'
GYM_WEEK_LOCK = Lock()


def event_view(raw):
    title = raw.get('summary', '').strip()
    if raw.get('status') == 'cancelled' or not re.fullmatch(r'персональная\s*·[^·]+·\s*сергей', title, re.I):
        return None
    start, end = raw.get('start', {}).get('dateTime'), raw.get('end', {}).get('dateTime')
    if not (start and end and raw.get('id')):
        return None
    return {'id': raw['id'], 'title': title, 'start': start, 'end': end,
            'location': raw.get('location', ''), 'clientId': raw.get('extendedProperties', {}).get('private', {}).get('trailClientId'),
            'canEdit': bool(raw.get('etag') and not raw.get('recurrence')),
            'canAlign': not bool(raw.get('attendees') or raw.get('recurringEventId') or raw.get('recurrence'))}


def date_range(payload):
    start, end = (date.fromisoformat(payload[key]) for key in ('from', 'to'))
    if not 0 < (end - start).days <= 31:
        raise ValueError('Выбери период не длиннее месяца')
    return (datetime.combine(start, time.min, BELGRADE), datetime.combine(end, time.min, BELGRADE))


def google_request(path='', params=None, body=None, method=None, etag=None, *, credentials=None):
    from google.auth.transport.requests import Request as GoogleAuthRequest
    from google.oauth2.service_account import Credentials

    calendar = quote(os.environ['TRAIL_GOOGLE_CALENDAR_ID'], safe='')
    credentials = credentials or Credentials.from_service_account_file(os.environ['TRAIL_GOOGLE_SERVICE_ACCOUNT'], scopes=SCOPES)
    if not credentials.valid:
        auth_request = GoogleAuthRequest()
        credentials.refresh(lambda *args, **kwargs: auth_request(*args, **{**kwargs, 'timeout': 10}))
    url = f'https://www.googleapis.com/calendar/v3/calendars/{calendar}/events{path}'
    if params:
        url += '?' + urlencode(params)
    headers = {'Authorization': f'Bearer {credentials.token}', 'Content-Type': 'application/json'}
    if etag:
        headers['If-Match'] = etag
    request = Request(url, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
    with urlopen(request, timeout=15) as response:
        data = response.read()
        return json.loads(data) if data else {}


def calendar_connected():
    return bool(os.environ.get('TRAIL_GOOGLE_SERVICE_ACCOUNT') and os.environ.get('TRAIL_GOOGLE_CALENDAR_ID'))


def calendar_session_request():
    from google.oauth2.service_account import Credentials
    credentials = Credentials.from_service_account_file(os.environ['TRAIL_GOOGLE_SERVICE_ACCOUNT'], scopes=SCOPES)
    return partial(google_request, credentials=credentials)


def event_link(event_id):
    calendar = os.environ.get('TRAIL_GOOGLE_CALENDAR_ID', '')
    if not calendar:
        return ''
    key = base64.urlsafe_b64encode(f'{event_id} {calendar}'.encode()).decode().rstrip('=')
    return f'https://calendar.google.com/calendar/event?eid={key}'


def calendar_rows(start, end, request):
    params = {'timeMin': start.isoformat(), 'timeMax': end.isoformat(), 'singleEvents': 'true',
              'orderBy': 'startTime', 'maxResults': '250', 'fields': f'nextPageToken,items({EVENT_FIELDS})'}
    for _ in range(20):
        response = request(params=params)
        yield from response.get('items', [])
        next_page = response.get('nextPageToken')
        if not next_page:
            return
        params['pageToken'] = next_page
    raise RuntimeError('Слишком много событий в Google Календаре')


def calendar_list(payload, request=google_request):
    start, end = date_range(payload)
    if not calendar_connected():
        source = os.environ.get('TRAIL_CALENDAR_SNAPSHOT')
        if not source:
            return {'mode': 'not-connected', 'events': []}
        snapshot = json.loads(Path(source).read_text())
        events = [{**event, 'url': event_link(event['id'])} for event in snapshot['events']
                  if start <= datetime.fromisoformat(event['start']) < end]
        events.sort(key=lambda event: datetime.fromisoformat(event['start']))
        return {'mode': 'snapshot', 'asOf': snapshot['asOf'], 'events': events}
    events = [event for raw in calendar_rows(start, end, request) if (event := event_view(raw))]
    for event in events:
        event['url'] = event_link(event['id'])
    return {'mode': 'live', 'events': events}


def calendar_align(payload, request=google_request):
    if not calendar_connected():
        return {'status': 'skipped'}
    event_id, client_id, name, expected = (payload[key] for key in ('eventId', 'clientId', 'clientName', 'expectedTitle'))
    if (not re.fullmatch(r'[a-zA-Z0-9_-]{1,300}', event_id) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,180}', client_id)
            or not re.fullmatch(r'[^·\r\n]{1,180}', name) or not name.strip()):
        raise ValueError('Некорректное событие или клиент')
    path = '/' + quote(event_id, safe='')
    raw = request(path=path, params={'fields': EVENT_FIELDS})
    event = event_view(raw)
    summary = f'Персональная · {name.strip()} · Сергей'
    if event and event['title'] == summary and event['clientId'] == client_id:
        return {'status': 'unchanged'}
    if (not event or not event['canAlign'] or not raw.get('etag') or event['title'] != expected
            or (event['clientId'] and event['clientId'] != client_id)):
        return {'status': 'skipped'}
    properties = raw.get('extendedProperties', {}).get('private', {})
    try:
        request(path=path, params={'sendUpdates': 'none'}, method='PATCH', etag=raw['etag'],
                body={'summary': summary, 'extendedProperties': {'private': {**properties, 'trailClientId': client_id}}})
    except HTTPError as error:
        if error.code in (404, 410, 412):
            error.close()
            return {'status': 'skipped'}
        raise
    return {'status': 'changed'}


def personal_event_body(event_id, name, location, starts, ends, properties):
    return {'id': event_id, 'summary': f'Персональная · {name} · Сергей', 'location': location,
            'description': 'Тип: персональная тренировка. Тренер: Сергей.', 'colorId': '10',
            'start': {'dateTime': starts.isoformat(), 'timeZone': 'Europe/Belgrade'},
            'end': {'dateTime': ends.isoformat(), 'timeZone': 'Europe/Belgrade'},
            'extendedProperties': {'private': properties}}


def calendar_book(payload, request=google_request):
    client_id, task_id = (payload[key] for key in ('clientId', 'taskId'))
    if any(not re.fullmatch(r'[a-zA-Z0-9_-]{1,180}', value) for value in (client_id, task_id)):
        raise ValueError('Некорректная задача или клиент')
    if not calendar_connected():
        return {'error': 'Сначала подключи Google Календарь'}
    name, location = (payload[key].strip() for key in ('clientName', 'location'))
    if not (0 < len(name) <= 180 and len(location) <= 180 and '·' not in name):
        raise ValueError('Проверь имя и место тренировки')
    starts, ends = session_times(payload, 15, 180)
    event_id = hashlib.sha256((client_id + ':' + task_id).encode()).hexdigest()[:32]
    body = personal_event_body(event_id, name, location, starts, ends, {'trailTaskId': task_id, 'trailClientId': client_id})
    try:
        raw = request(params={'sendUpdates': 'none'}, body=body)
    except HTTPError as error:
        if error.code != 409:
            raise
        raw = request(path='/' + event_id)
    event = event_view(raw)
    if (not event or event['clientId'] != client_id or datetime.fromisoformat(event['start']) != starts
            or datetime.fromisoformat(event['end']) != ends or event['location'] != location):
        return {'error': 'Для задачи уже есть тренировка с другим временем. Проверь календарь.'}
    event['url'] = event_link(event_id)
    return {'event': event}


def session_times(payload, minimum, maximum):
    duration = payload['minutes']
    if type(duration) is not int or not minimum <= duration <= maximum:
        raise ValueError('Проверь длительность тренировки')
    start_time = time.fromisoformat(payload['time'])
    if start_time.tzinfo or start_time.second or start_time.microsecond:
        raise ValueError('Укажи время Белграда с точностью до минуты')
    starts = datetime.combine(date.fromisoformat(payload['day']), start_time, BELGRADE)
    utc_start = starts.astimezone(timezone.utc)
    if utc_start.astimezone(BELGRADE) != starts or starts.replace(fold=1).utcoffset() != starts.utcoffset():
        raise ValueError('Выбери другое время из-за перехода на летнее или зимнее время')
    return starts, (utc_start + timedelta(minutes=duration)).astimezone(BELGRADE)


def gym_place(location):
    return not re.match(r'^улица\s*·', location, re.I) and bool(
        re.search(r'\bgym\b|teretana|(^|\s)зал(\s|$)|fitness|фитнес', location, re.I))


def outside_place(location):
    return not gym_place(location) and bool(
        re.search(r'кал[еи]мегдан|kalemegdan|улица|outdoor|\bpark\b|парк|ада циганлия|ada ciganlija', location, re.I))


def coach_week_event(raw):
    event = event_view(raw)
    props = raw.get('extendedProperties', {}).get('private', {})
    if event:
        return {**event, 'copySource': props.get('trailGymCopySource'), 'copyWeek': props.get('trailGymCopyWeek')}
    title = raw.get('summary', '').strip()
    start, end = raw.get('start', {}).get('dateTime'), raw.get('end', {}).get('dateTime')
    if (raw.get('status') != 'cancelled' and start and end
            and re.fullmatch(r'группа\s*·[^·]+·[^·]*\bсергей\b[^·]*', title, re.I)):
        return {'id': raw['id'], 'title': title, 'start': start, 'end': end, 'kind': 'group', 'location': raw.get('location', '')}
    return None


def gym_client_name(title):
    parts = title.split('·')
    return tuple(sorted(parts[1].casefold().replace('ё', 'е').split())) if len(parts) == 3 else ()


def same_gym_client(event, client_id, title):
    linked = event.get('clientId')
    return event.get('kind') != 'group' and (linked == client_id or not linked and
                                              gym_client_name(event['title']) == gym_client_name(title))


def overlaps(start, end, event):
    return (start.timestamp() < datetime.fromisoformat(event['end']).timestamp() and
            end.timestamp() > datetime.fromisoformat(event['start']).timestamp())


def calendar_book_gym(payload, request=None, *, now=None):
    return calendar_book_personal({**payload, 'kind': 'gym'}, request=request, now=now)


def calendar_book_personal(payload, request=None, *, now=None):
    if not calendar_connected():
        return {'error': 'Подключи Google Календарь к сервису на Mac.'}
    client_id, booking_id = (payload[key] for key in ('clientId', 'bookingId'))
    name, location = (payload[key].strip() for key in ('clientName', 'location'))
    kind = payload.get('kind')
    matches_place = {'gym': gym_place, 'outside': outside_place}.get(kind)
    if (any(not re.fullmatch(r'[a-zA-Z0-9_-]{1,180}', value) for value in (client_id, booking_id))
            or not re.fullmatch(r'[^·\r\n]{1,180}', name)
            or len(location) > 180 or not matches_place or not matches_place(location)):
        return {'error': 'Проверь клиента и место тренировки.'}
    try:
        starts, ends = session_times(payload, 15, 180)
    except ValueError as error:
        return {'error': str(error)}
    current = (now or datetime.now(BELGRADE)).timestamp()
    if payload.get('completed') is True:
        if ends.timestamp() > current:
            return {'error': 'Подтвердить проведение можно после окончания тренировки.'}
    elif starts.timestamp() <= current:
        if 'completed' in payload:
            return {'error': 'Подтверди, что тренировка состоялась.' if ends.timestamp() <= current
                    else 'Добавить состоявшуюся тренировку можно после её окончания.'}
        return {'error': 'Выбери время в будущем.'}
    when = starts.astimezone(timezone.utc).isoformat()
    event_id = hashlib.sha256(f'{kind}-booking\n{booking_id}\n{client_id}\n{when}'.encode()).hexdigest()[:40]
    body = personal_event_body(event_id, name, location, starts, ends, {'trailClientId': client_id})
    request = request or calendar_session_request()
    occupied = {'error': 'На это время у Сергея уже есть занятие. Выбери другой час или измени существующую встречу.'}

    def receipt(event, status):
        if (event and same_gym_client(event, client_id, body['summary']) and event['location'] == location
                and datetime.fromisoformat(event['start']) == starts and datetime.fromisoformat(event['end']) == ends):
            return {'event': {**event, 'url': event_link(event['id'])}, 'status': status}
        return occupied

    with GYM_WEEK_LOCK:
        for raw in calendar_rows(starts, ends, request):
            event = coach_week_event(raw)
            if event and overlaps(starts, ends, event):
                return receipt(event, 'existing')
        try:
            raw = request(params={'sendUpdates': 'none'}, body=body)
        except HTTPError as error:
            if error.code != 409:
                raise
            error.close()
            try:
                raw = request(path='/' + event_id, params={'fields': EVENT_FIELDS})
            except HTTPError as missing:
                if missing.code not in (404, 410):
                    raise
                missing.close()
                return {'error': 'Этот слот ранее отменён. Выбери другое время или восстанови встречу в календаре.'}
            if raw.get('status') == 'cancelled':
                return {'error': 'Этот слот ранее отменён. Выбери другое время или восстанови встречу в календаре.'}
            return receipt(event_view(raw), 'existing')
        return receipt(event_view(raw), 'created')


def copy_gym_rows(rows, source, target, first, last, now, request):
    result = []
    for item in rows:
        source_id, client_id, name = (item[key] for key in ('sourceId', 'clientId', 'clientName'))
        original = source.get(source_id)
        if (not original or any(item[key] != original[field] for key, field in
                (('sourceStart', 'start'), ('sourceEnd', 'end'), ('sourceLocation', 'location'), ('sourceTitle', 'title')))
                or original['clientId'] not in (None, client_id)):
            result.append({'sourceId': source_id, 'status': 'source-changed'})
            continue
        try:
            starts, ends = session_times(item, 1, 1440)
            location = item['location'].strip()
            if (not first <= starts < last or ends > last or starts <= now or len(location) > 180 or not gym_place(location)):
                raise ValueError()
        except ValueError:
            result.append({'sourceId': source_id, 'status': 'invalid-slot'})
            continue
        title = f'Персональная · {name} · Сергей'
        same_client = [event for event in target if same_gym_client(event, client_id, title)]
        duplicate = any(e.get('copySource') == source_id and e.get('copyWeek') == first.date().isoformat() for e in target)
        if duplicate or any(gym_place(e['location']) and datetime.fromisoformat(e['start']) == starts for e in same_client):
            result.append({'sourceId': source_id, 'status': 'existing'})
            continue
        if any(overlaps(starts, ends, event) for event in target):
            result.append({'sourceId': source_id, 'status': 'overlap'})
            continue
        if not item.get('allowSameDay') and any(gym_place(e['location']) and
                datetime.fromisoformat(e['start']).astimezone(BELGRADE).date() == starts.date() for e in same_client):
            result.append({'sourceId': source_id, 'status': 'same-day'})
            continue
        week = first.date().isoformat()
        event_id = hashlib.sha256(f"gym-week\n{os.environ['TRAIL_GOOGLE_CALENDAR_ID']}\n{week}\n{source_id}".encode()).hexdigest()[:40]
        body = personal_event_body(event_id, name, location, starts, ends, {'trailClientId': client_id,
                                   'trailGymCopySource': source_id, 'trailGymCopyWeek': week})
        status = 'failed'
        try:
            request(params={'sendUpdates': 'none', 'fields': 'id'}, method='POST', body=body)
            status = 'created'
            target.append(coach_week_event(body))
        except HTTPError as error:
            code = error.code
            error.close()
            if code == 409:
                try:
                    existing = request(path='/' + event_id, params={'fields': EVENT_FIELDS})
                    props = existing.get('extendedProperties', {}).get('private', {})
                    if existing.get('status') == 'cancelled' or props.get('trailGymCopySource') == source_id and props.get('trailGymCopyWeek') == week:
                        status = 'existing'
                        if saved := coach_week_event(existing):
                            target.append(saved)
                except HTTPError as conflict:
                    if conflict.code == 410:
                        status = 'existing'
                    conflict.close()
                except OSError:
                    pass
        except OSError:
            pass
        result.append({'sourceId': source_id, 'status': status})
    return result


def calendar_gym_week(payload, request=None, *, now=None):
    if not calendar_connected():
        return {'error': 'Подключи Google Календарь к сервису на Mac.'}
    now = now or datetime.now(BELGRADE)
    requested = date.fromisoformat(payload['from'])
    monday = now.astimezone(BELGRADE).date() - timedelta(days=now.astimezone(BELGRADE).weekday())
    if requested not in (monday, monday + timedelta(days=7)):
        return {'error': 'Выбери эту или следующую неделю.'}
    action = payload['action']
    rows = payload.get('rows')
    if action not in ('preview', 'publish'):
        raise ValueError('Проверь действие')
    if action == 'publish':
        if not isinstance(rows, list) or not 1 <= len(rows) <= 80:
            raise ValueError('Проверь список тренировок')
        for item in rows:
            if (not isinstance(item, dict) or any(not isinstance(item.get(key), str) for key in
                    ('sourceId', 'clientId', 'clientName', 'sourceStart', 'sourceEnd', 'sourceLocation', 'sourceTitle',
                     'day', 'time', 'location'))
                    or not re.fullmatch(r'[a-zA-Z0-9_-]{1,300}', item['sourceId'])
                    or not re.fullmatch(r'[a-zA-Z0-9_-]{1,180}', item['clientId'])
                    or not re.fullmatch(r'[^·\r\n]{1,180}', item['clientName']) or not item['clientName'].strip()
                    or type(item.get('allowSameDay', False)) is not bool):
                raise ValueError('Проверь клиента и исходную тренировку')
        if len({item['sourceId'] for item in rows}) != len(rows):
            raise ValueError('Исходная тренировка повторяется')
    request = request or calendar_session_request()
    first = datetime.combine(requested, time.min, BELGRADE)
    last = first + timedelta(days=7)
    source = {event['id']: event for raw in calendar_rows(first - timedelta(days=7), first, request)
              if (event := event_view(raw)) and gym_place(event['location'])
              and first - timedelta(days=7) <= datetime.fromisoformat(event['start']) < first}
    if action == 'preview':
        target = [event for raw in calendar_rows(first, last, request) if (event := coach_week_event(raw))]
        return {'source': list(source.values()), 'target': target}
    with GYM_WEEK_LOCK:
        target = [event for raw in calendar_rows(first, last, request) if (event := coach_week_event(raw))]
        return {'results': copy_gym_rows(rows, source, target, first, last, now, request)}


def calendar_change(payload, request=google_request):
    event_id, action = (payload[key] for key in ('eventId', 'action'))
    if action not in ('edit', 'cancel') or not re.fullmatch(r'[a-zA-Z0-9_-]{1,300}', event_id):
        raise ValueError('Некорректное событие')
    if not calendar_connected():
        return {'error': 'Сначала подключи Google Календарь'}
    expected = payload['expected']
    path = '/' + quote(event_id, safe='')
    conflict = {'error': 'Тренировка изменилась в Google Календаре. Обнови расписание.'}
    try:
        raw = request(path=path, params={'fields': EVENT_FIELDS})
        if action == 'cancel' and raw.get('status') == 'cancelled':
            return {'status': 'cancelled'}
        event = event_view(raw)
        if not event or not event['canEdit']:
            return {'error': 'Открой тренировку в Google Календаре, чтобы изменить её.'}
        if action == 'edit':
            start, end = session_times(payload, 1, 1440)
            location = payload['location'].strip()
            if len(location) > 180:
                raise ValueError('Слишком длинное место тренировки')
            if (datetime.fromisoformat(event['start']) == start and datetime.fromisoformat(event['end']) == end
                    and event['location'] == location):
                return {'event': {**event, 'url': event_link(event_id)}}
        if any(event[key] != expected[key] for key in ('start', 'end', 'location')):
            return conflict
        params = {'sendUpdates': 'none'}
        if action == 'cancel':
            request(path=path, method='DELETE', etag=raw['etag'], params=params)
            return {'status': 'cancelled'}
        body = {'start': {'dateTime': start.isoformat(), 'timeZone': 'Europe/Belgrade'},
                'end': {'dateTime': end.isoformat(), 'timeZone': 'Europe/Belgrade'}, 'location': location}
        params['fields'] = EVENT_FIELDS
        changed = event_view(request(path=path, method='PATCH', etag=raw['etag'], params=params, body=body))
        if not changed:
            return conflict
        return {'event': {**changed, 'url': event_link(event_id)}}
    except HTTPError as error:
        if error.code in (404, 410, 412):
            error.close()
            if action == 'cancel' and error.code in (404, 410):
                return {'status': 'cancelled'}
            return conflict
        raise
