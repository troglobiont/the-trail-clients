import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityCards,activityEdit} from '../src/activity-cards.js';
import {polarSummary,suuntoSummary} from '../src/calendar-ui.js';

const polar={clientId:'owner',start:'2026-12-25T16:55:33Z',sport:'RUNNING',detail:'RUNNING',seconds:113.973,meters:142};
const suunto={clientId:'owner',start:'2026-12-25T16:55:54.504Z',activity:1,seconds:146.49,meters:214.06};

test('the calendar edit targets both sources together and removal only targets the selected card',()=>{
  const [walk]=activityCards([{...polar,id:'p',displayType:'Прогулка'}],[{...suunto,id:'s'}]);
  assert.deepEqual(activityEdit(walk,'Прогулка'),{p_polar:'p',p_suunto:'s',p_type:'Прогулка',p_hidden:false});
  assert.deepEqual(activityEdit({polar:{id:'short'}},null,true),{p_polar:'short',p_suunto:null,p_type:null,p_hidden:true});
  assert.equal(activityEdit(walk,'').p_type,null);
});

test('one card retains both measurements and keeps the short recording separate',()=>{
  const short={...polar,start:'2026-12-25T16:54:44Z',seconds:3,meters:2};
  const cards=activityCards([short,polar],[suunto]);
  assert.deepEqual(cards,[{polar,suunto},{polar:short}]);
  assert.equal(polarSummary(cards[0].polar).metrics,'1 мин 54 с · 142 м');
  assert.equal(suuntoSummary(cards[0].suunto).metrics,'2 мин 26 с · 214,06 м');
});
test('ambiguous matches and distinct athletes or sports stay separate',()=>{
  assert.equal(activityCards([polar,{...polar}],[suunto]).length,3);
  assert.equal(activityCards([polar],[suunto,{...suunto}]).length,3);
  for(const change of [{clientId:'other'},{activity:2},{seconds:300},{start:'2026-12-25T16:55:58Z'}]){
    assert.equal(activityCards([polar],[{...suunto,...change}]).length,2);
  }
  assert.deepEqual(activityCards([],[suunto]),[{suunto}]);
});
