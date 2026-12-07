import {test} from 'node:test';
import assert from 'node:assert/strict';
import {money,monthName,fmtDate,fmtDateTime} from '../lib/format.ts';
test('financial formatting',()=>{assert.equal(money(1234.5),'1,234.5 ₪');assert.equal(money(0),'0 ₪');});
test('Arabic month and date formatting',()=>{assert.equal(monthName('2026-01'),'يناير');assert.equal(monthName('2026-12'),'ديسمبر');assert.equal(fmtDate('2026-12-07'),'07/12/2026');assert.equal(fmtDateTime(null),'—');});
