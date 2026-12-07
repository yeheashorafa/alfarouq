const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validDate,validPassword,validId,validAmount}=require('../src/validation');
test('calendar validation',()=>{for(const v of ['2024-02-29','2026-12-07']) assert.ok(validDate(v));for(const v of ['2026-02-29','2026-02-30','2026-13-01',null,[]]) assert.ok(!validDate(v));});
test('password bounds include UTF-8 bytes',()=>{assert.ok(validPassword('a'.repeat(8)));assert.ok(!validPassword('a'.repeat(73)));assert.ok(!validPassword('ع'.repeat(40)));assert.ok(!validPassword(12345678));});
test('positive integer IDs',()=>{for(const v of [1,'2']) assert.ok(validId(v));for(const v of [0,-1,1.2,true,null,'1e2',[]]) assert.ok(!validId(v));});
test('financial amount bounds and precision',()=>{for(const v of [0.01,12.34,'10.20',1e7]) assert.ok(validAmount(v));for(const v of [0,-1,Infinity,NaN,true,null,[],1.234,'1e3',1e8]) assert.ok(!validAmount(v));});
