import {test} from 'node:test';
import assert from 'node:assert/strict';
import {money,monthName,fmtDate,fmtDateTime} from '../lib/format.ts';
test('financial formatting',()=>{assert.equal(money(1234.5),'1,234.5 ₪');assert.equal(money(0),'0 ₪');});
test('Arabic month and date formatting',()=>{assert.equal(monthName('2026-01'),'يناير');assert.equal(monthName('2026-12'),'ديسمبر');assert.equal(fmtDate('2026-12-07'),'07/12/2026');assert.equal(fmtDateTime(null),'—');});

import {endDate,shiftDate,sum} from '../lib/operations.ts';
test('week and calendar month boundaries',()=>{
 assert.equal(endDate('2024-02-01',true),'2024-02-29');
 assert.equal(endDate('2026-12-28',false),'2027-01-04');
 assert.equal(shiftDate('2026-12-31',1),'2027-01-01');
});
test('cent-accurate UI totals',()=>{
 assert.equal(sum([{remaining:'0.10'},{remaining:'0.20'}],'remaining'),0.3);
});
