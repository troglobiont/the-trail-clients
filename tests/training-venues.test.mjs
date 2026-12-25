import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyState,exportState,parseImport,validateState} from '../src/core.js';
import {cloudData,beginCloudSync,receiveCloudData,trackCloudChanges,prepareCloudWrite} from '../src/cloud-state.js';
import {googleMapsLink,saveTrainingVenue,trainingVenues,venueForLocation,venueLocation} from '../src/training-venues.js';
import {matchesScheduleKind,personalLocationLabel} from '../src/calendar-ui.js';

const gym={name:'Тестовый центр',kind:'gym',mapUrl:'https://maps.app.goo.gl/Demo123'};

test('track a reusable place as an ordinary synced event and keep old calendar names after a rename',()=>{
  const state=emptyState();
  beginCloudSync(state,'10000000-0000-4000-8000-000000000001');
  receiveCloudData(state,{revision:1,data:cloudData(state)});
  const before=structuredClone(state);
  const venue=saveTrainingVenue(state,gym);
  assert.equal(saveTrainingVenue(state,gym).id,venue.id);
  assert.equal(trainingVenues(state).length,1);
  assert.throws(()=>saveTrainingVenue(state,{...gym,mapUrl:'https://maps.app.goo.gl/Other123'}),/уже есть/u);
  const location=venueLocation(venue,true);
  assert(matchesScheduleKind({location},'gym'));
  assert.equal(venueForLocation(state,location).mapUrl,gym.mapUrl);
  const renamed=saveTrainingVenue(state,{...gym,name:'Новый тестовый центр'},venue.id);
  assert.equal(venueForLocation(state,location).id,renamed.id);
  assert.equal(venueForLocation(state,venueLocation(renamed,false)).mapUrl,gym.mapUrl);
  trackCloudChanges(before,state);
  assert.deepEqual(prepareCloudWrite(state).changes.events[venue.id],renamed);
  validateState(state);
  assert.equal(venueForLocation(parseImport(exportState(state)),location).mapUrl,gym.mapUrl);
});

test('only Google Maps destinations are accepted, with short share links and local Google Maps URLs',()=>{
  assert.equal(googleMapsLink(gym.mapUrl),gym.mapUrl);
  const full='https://www.google.rs/maps/place/Demo';
  assert.equal(googleMapsLink(full),full);
  for(const value of ['http://www.google.com/maps/place/Demo','https://google.com.example/maps',
    'https://google.com/search?q=maps','https://other.example@www.google.com/maps','javascript:alert(0)','https://goo.gl/abc'])
    assert.equal(googleMapsLink(value),null);
});


test('older Mega Gym spellings resolve to the same canonical place',async()=>{
  assert.equal(personalLocationLabel('Зал · Mega Gym Central'),'Mega Gym Central');
  assert.equal(personalLocationLabel('Mega Gym'),'Mega Gym Central');
  const {canonicalTrainingLocation}=await import('../src/training-venues.js');
  assert.equal(canonicalTrainingLocation('MegaGym'),'Mega Gym Central');
  assert.equal(canonicalTrainingLocation('Зал · Mega Gym'),'Зал · Mega Gym Central');
  assert.equal(canonicalTrainingLocation('Mega Gym Central из-за погоды'),'Mega Gym Central');
  assert.equal(canonicalTrainingLocation('Калемегдан'),'Калемегдан');
});
