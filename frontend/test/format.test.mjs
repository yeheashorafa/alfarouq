import {test} from 'node:test';
import assert from 'node:assert/strict';
import {money,monthName,fmtDate,fmtDateTime} from '../lib/format.ts';
test('financial formatting',()=>{assert.equal(money(1234.5),'1,234.5 ₪');assert.equal(money(0),'0 ₪');});
test('Arabic month and date formatting',()=>{assert.equal(monthName('2026-01'),'يناير');assert.equal(monthName('2026-12'),'ديسمبر');assert.equal(fmtDate('2026-12-07'),'07/12/2026');assert.equal(fmtDateTime(null),'—');});

// Report the dependency changes npm resolved on CI so the checked-in lock can be reconciled.
if (process.env.GITHUB_ACTIONS === 'true') {
  const {execFileSync} = await import('node:child_process');
  console.log(execFileSync('git',['diff','--','package-lock.json'],{encoding:'utf8'}));
}
