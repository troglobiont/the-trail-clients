import os
import unittest
from datetime import datetime
from urllib.error import HTTPError
from unittest.mock import patch

from server.calendar_sync import (
    calendar_align, calendar_book, calendar_book_gym, calendar_book_personal, calendar_change, calendar_gym_week, calendar_list,
)


class CalendarSyncTest(unittest.TestCase):
    def test_direct_gym_booking_is_linked_to_the_client_and_does_not_use_a_task(self):
        rows = []

        def google(path='', params=None, body=None):
            if body is not None:
                self.assertEqual(params, {'sendUpdates':'none'})
                rows.append({**body, 'etag':'stored'})
                return rows[-1]
            return {'items':rows}

        future = {'bookingId':'manual-one','clientId':'test-client','clientName':'Тестова Анна',
                  'day':'2026-11-30','time':'11:00','minutes':60,'location':'Зал · Тест'}
        now=datetime.fromisoformat('2026-11-30T09:00:00+01:00')
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            def book(**changes):
                return calendar_book_gym({**future, **changes}, request=google, now=now)

            self.assertIn('будущем',book(time='08:00')['error'])
            first=book()
            self.assertEqual(first['status'],'created')
            self.assertEqual(first['event']['clientId'],'test-client')
            self.assertEqual(first['event']['start'],'2026-11-30T11:00:00+01:00')
            repeat=book(bookingId='opened-again')
            self.assertEqual(repeat['event']['id'],first['event']['id'])
            self.assertEqual(repeat['status'],'existing')
            self.assertIn('уже есть занятие',book(time='11:30',clientId='other')['error'])
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['extendedProperties']['private'],{'trailClientId':'test-client'})

    def test_direct_outdoor_booking_keeps_the_client_link_and_blocks_overlaps_with_gym(self):
        rows = []

        def google(path='', params=None, body=None):
            if body is not None:
                rows.append({**body, 'etag': 'stored'})
                return rows[-1]
            return {'items': rows}

        slot = {'bookingId':'outdoor-one','clientId':'outdoor-client','clientName':'Тестов Владимир',
                'day':'2026-12-01','time':'11:00','minutes':60,'kind':'outside','location':'Улица · Fitness Park'}
        now = datetime.fromisoformat('2026-11-30T09:00:00+01:00')
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            def book(**changes):
                return calendar_book_personal({**slot, **changes}, request=google, now=now)

            self.assertIn('error', book(kind='group'))
            self.assertIn('error', book(location='Mega Gym'))
            first = book()
            self.assertEqual(first['status'], 'created')
            self.assertEqual(first['event']['clientId'], slot['clientId'])
            self.assertEqual(first['event']['location'], slot['location'])
            self.assertEqual(book()['status'], 'existing')
            self.assertIn('уже есть занятие', book(kind='gym', location='Зал', time='11:30')['error'])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['extendedProperties']['private'], {'trailClientId':slot['clientId']})

    def test_retroactive_booking_requires_confirmation_and_an_ended_slot(self):
        rows = []

        def google(path='', params=None, body=None):
            if body is not None:
                rows.append({**body, 'etag': 'stored'})
                return rows[-1]
            return {'items': rows}

        slot = {'bookingId':'retro-one','clientId':'outdoor-client','clientName':'Тестова Кристина',
                'day':'2026-11-30','time':'09:00','minutes':60,'kind':'outside','location':'Улица'}
        now = datetime.fromisoformat('2026-11-30T10:30:00+01:00')
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            def book(**changes):
                return calendar_book_personal({**slot, **changes}, request=google, now=now)

            self.assertIn('Подтверди', book(completed=False)['error'])
            self.assertIn('окончания', book(completed=True, time='10:00')['error'])
            self.assertIn('окончания', book(completed=True, time='12:00')['error'])
            self.assertEqual(rows, [])
            first = book(completed=True)
            self.assertEqual(first['status'], 'created')
            self.assertEqual(first['event']['clientId'], slot['clientId'])
            self.assertEqual(first['event']['start'], '2026-11-30T09:00:00+01:00')
            self.assertEqual(book(completed=True)['status'], 'existing')
        self.assertEqual(len(rows), 1)
        self.assertNotIn('attendees', rows[0])

    def test_gym_week_copies_editable_future_slots_and_is_idempotent_even_after_a_move(self):
        def event(id, day, hour, location='Тестовый зал', summary='Персональная · Тестова Анна · Сергей', **extra):
            return {'id':id,'summary':summary,'start':{'dateTime':f'{day}T{hour:02d}:00:00+01:00'},
                    'end':{'dateTime':f'{day}T{hour+1:02d}:00:00+01:00'},'location':location,**extra}

        rows = {
            'source':event('source','2026-11-24',18,attendees=[{'self':True}],
                           extendedProperties={'private':{'trailClientId':'anna','trailTaskId':'old-task'}}),
            'outdoor':event('outdoor','2026-11-24',20,'Парк'),
            'cancelled':event('cancelled','2026-11-23',10,status='cancelled'),
            'group':event('group','2026-12-01',18,'Парк','Группа · Парк · Шелковой Сергей'),
            'existing':event('existing','2026-12-01',14,extendedProperties={'private':{'trailClientId':'anna'}}),
        }
        writes = []

        def request(path='',params=None,body=None,method=None):
            if method=='POST':
                writes.append((body,params))
                rows[body['id']]=body
                return {'id':body['id']}
            if path:
                return rows[path.lstrip('/')]
            first,last=(datetime.fromisoformat(params[key]) for key in ('timeMin','timeMax'))
            return {'items':[item for item in rows.values() if first<=datetime.fromisoformat(item['start']['dateTime'])<last]}

        week='2026-11-30'
        now=datetime.fromisoformat('2026-11-30T09:00:00+01:00')
        original=rows['source']
        item={'sourceId':'source','sourceStart':original['start']['dateTime'],'sourceEnd':original['end']['dateTime'],
              'sourceTitle':original['summary'],'sourceLocation':original['location'],
              'clientId':'anna','clientName':'Тестова Анна','day':'2026-12-01','time':'18:00','minutes':60,
              'location':'Тестовый зал','allowSameDay':False}
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            def action(kind, **kw):
                return calendar_gym_week({'action':kind,'from':week,**kw},request=request,now=now)

            preview=action('preview')
            self.assertEqual([e['id'] for e in preview['source']],['source'])
            self.assertEqual(writes,[])
            def result(**changes):
                return action('publish', rows=[{**item,**changes}])['results'][0]['status']

            self.assertEqual(result(day='2026-11-30',time='07:30'),'invalid-slot')
            self.assertEqual(result(sourceTitle='Заменили клиента'),'source-changed')
            self.assertEqual(result(),'overlap')
            self.assertEqual(result(time='14:00'),'existing')
            self.assertEqual(result(time='19:15'),'same-day')
            self.assertEqual(result(time='19:15',allowSameDay=True),'created')
            self.assertEqual(result(day='2026-12-03',time='20:30'),'existing')
        self.assertEqual(len(writes),1)
        body,params=writes[0]
        self.assertEqual(params['sendUpdates'],'none')
        self.assertNotIn('attendees',body)
        self.assertNotIn('trailTaskId',body['extendedProperties']['private'])
        self.assertEqual(body['start']['dateTime'],'2026-12-01T19:15:00+01:00')
        self.assertEqual(len(rows),6)

    def test_edit_updates_only_the_selected_occurrence_and_is_safe_to_retry(self):
        start, end = '2026-11-19T17:00:00+01:00', '2026-11-19T18:00:00+01:00'
        stored = {'id':'instance','summary':'Персональная · Тестовая Вера · Сергей','etag':'"v1"',
                  'recurringEventId':'series','start':{'dateTime':start},'end':{'dateTime':end},'location':'Парк'}
        writes = []

        def request(**kwargs):
            if kwargs.get('method') == 'PATCH':
                writes.append(kwargs)
                stored.update(kwargs['body'])
            return stored

        payload = {'eventId':'instance','action':'edit','expected':{'start':start,'end':end,'location':'Парк'},
                   'day':'2026-11-21','time':'16:00','minutes':75,'location':'Зал'}
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            first = calendar_change(payload,request=request)
            second = calendar_change(payload,request=request)
            self.assertIn('error',calendar_change({**payload,'location':'Калемегдан'},request=request))
        self.assertEqual(first,second)
        self.assertEqual(first['event']['start'],'2026-11-21T16:00:00+01:00')
        self.assertEqual(first['event']['end'],'2026-11-21T17:15:00+01:00')
        self.assertEqual(len(writes),1)
        self.assertEqual((writes[0]['path'],writes[0]['etag']),('/instance','"v1"'))
        self.assertEqual(writes[0]['params']['sendUpdates'],'none')
        self.assertEqual(set(writes[0]['body']),{'start','end','location'})

    def test_cancel_checks_the_actual_times_and_rejects_recurring_series(self):
        start, end = '2026-11-19T17:00:00+01:00', '2026-11-19T18:00:00+01:00'
        stored = {'id':'training','summary':'Персональная · Тестовая Вера · Сергей','etag':'"v1"',
                  'start':{'dateTime':start},'end':{'dateTime':end},'location':'Парк'}
        deletes = []

        def request(**kwargs):
            if kwargs.get('method') == 'DELETE':
                deletes.append(kwargs)
                stored['status'] = 'cancelled'
                return {}
            return stored

        payload = {'eventId':'training','action':'cancel','expected':{'start':start,'end':end,'location':'Парк'}}
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            self.assertIn('error',calendar_change({**payload,'expected':{**payload['expected'],'location':'Старый зал'}},request=request))
            stored['recurrence'] = ['RRULE:FREQ=WEEKLY']
            self.assertIn('error',calendar_change(payload,request=request))
            del stored['recurrence']
            self.assertEqual(calendar_change(payload,request=request),{'status':'cancelled'})
            self.assertEqual(calendar_change(payload,request=request),{'status':'cancelled'})
        self.assertEqual(deletes,[{'path':'/training','params':{'sendUpdates':'none'},'method':'DELETE','etag':'"v1"'}])

    def test_align_patches_only_title_and_client_for_an_unchanged_event(self):
        event = {'id':'existing','summary':'Персональная · Владимир · Сергей','etag':'"v1"',
                 'start':{'dateTime':'2026-11-17T17:30:00+01:00'},'end':{'dateTime':'2026-11-17T18:30:00+01:00'},
                 'extendedProperties':{'private':{'trailTaskId':'some-task'}}}
        writes = []

        def request(**kwargs):
            if kwargs.get('method') == 'PATCH':
                writes.append(kwargs)
            return event

        payload = {'eventId':'existing','expectedTitle':event['summary'],'clientId':'client-1','clientName':'Тестов Владимир'}
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT':'test','TRAIL_GOOGLE_CALENDAR_ID':'test'}):
            self.assertEqual(calendar_align(payload,request=request),{'status':'changed'})
            event['attendees'] = [{}]
            self.assertEqual(calendar_align(payload,request=request),{'status':'skipped'})
        self.assertEqual(writes,[{'path':'/existing','params':{'sendUpdates':'none'},'method':'PATCH','etag':'"v1"',
            'body':{'summary':'Персональная · Тестов Владимир · Сергей',
                    'extendedProperties':{'private':{'trailTaskId':'some-task','trailClientId':'client-1'}}}}])

    def test_list_only_includes_coachs_personal_sessions_and_paginates(self):
        event = {'id': 'existing', 'summary': 'Персональная · Эмилия · Сергей',
                 'start': {'dateTime': '2026-11-19T15:30:00+01:00'},
                 'end': {'dateTime': '2026-11-19T16:30:00+01:00'}}
        pages = []

        def request(params):
            pages.append(params.get('pageToken'))
            if len(pages) == 1:
                return {'items': [{**event, 'summary': 'Групповая тренировка'},
                                  {**event, 'summary': 'Персональная · Эмилия · Другой тренер'},
                                  {**event, 'status': 'cancelled'}], 'nextPageToken': 'page2'}
            return {'items': [event]}

        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT': 'test', 'TRAIL_GOOGLE_CALENDAR_ID': 'test'}):
            result = calendar_list({'from': '2026-11-17', 'to': '2026-11-21'}, request=request)
        self.assertEqual(pages, [None, 'page2'])
        self.assertEqual(result['mode'], 'live')
        self.assertEqual([item['id'] for item in result['events']], ['existing'])

    def test_retry_returns_same_event_in_belgrade_time_without_invitations(self):
        stored = {}

        def request(path='', params=None, body=None):
            if path:
                return stored[path[1:]]
            self.assertEqual(params, {'sendUpdates': 'none'})
            self.assertNotIn('attendees', body)
            if body['id'] in stored:
                raise HTTPError('https://calendar.google.com', 409, 'Exists', {}, None)
            stored[body['id']] = body
            return body

        booking = {'taskId': 'task-1', 'clientId': 'client-1', 'clientName': 'Тестовый клиент',
                   'day': '2026-07-22', 'time': '15:30', 'minutes': 60, 'location': 'Зал'}
        with patch.dict(os.environ, {'TRAIL_GOOGLE_SERVICE_ACCOUNT': 'test', 'TRAIL_GOOGLE_CALENDAR_ID': 'test'}):
            first = calendar_book(booking, request=request)
            second = calendar_book(booking, request=request)
            changed = calendar_book({**booking, 'time': '16:30'}, request=request)
        self.assertEqual(first, second)
        self.assertEqual(first['event']['start'], '2026-07-22T15:30:00+02:00')
        self.assertEqual(len(stored), 1)
        self.assertIn('error', changed)
