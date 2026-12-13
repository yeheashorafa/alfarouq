import {test,expect} from '@playwright/test';
import {randomBytes} from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
test('admin and editor workflows on isolated data',async({page})=>{
 test.setTimeout(180000);
 const password=process.env.QA_ADMIN_PASSWORD!;
 const editorPassword=randomBytes(16).toString('hex');
 await page.goto('/admin/login');
 await page.getByLabel('اسم المستخدم').fill('qa_admin');
 await page.getByLabel('كلمة المرور').fill(password);
 await page.getByRole('button',{name:'دخول',exact:true}).click();
 await expect(page.getByRole('heading',{name:/أهلًا/})).toBeVisible();
 await page.goto('/admin/users');
 await page.getByLabel('الاسم',{exact:true}).fill('QA Editor');
 await page.getByLabel('اسم المستخدم (إنجليزي)').fill('qa_editor');
 await page.getByLabel('كلمة المرور (8 أحرف+)').fill(editorPassword);
 await page.getByRole('button',{name:'إضافة',exact:true}).click();
 await expect(page.getByText('QA Editor',{exact:false}).first()).toBeVisible();
 await page.goto('/admin/settings');
 await page.getByLabel('الاسم',{exact:true}).fill('QA Payer');
 await page.getByLabel('المهمة',{exact:true}).fill('QA Service');
 await page.getByRole('button',{name:'إضافة مسؤول دفع'}).click();
 await expect(page.getByText('QA Payer',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'تسجيل الخروج'}).click();
 await expect(page).toHaveURL(/login/);
 await page.getByLabel('اسم المستخدم').fill('qa_editor');
 await page.getByLabel('كلمة المرور').fill(editorPassword);
 await page.getByRole('button',{name:'دخول',exact:true}).click();
 await expect(page.getByRole('heading',{name:/أهلًا/})).toBeVisible();
 expect((await page.request.get('/api/admin/users')).status()).toBe(403);
 await page.goto('/admin/transactions');
 await expect(page.getByLabel('مسؤول الدفع')).toContainText('QA Payer');
 for(const name of ['أبو كريم الشرفا خدمات','أبو كريم الشرفا مياه','أبو آدم الحلاق','أبو العز شحادة','أبو مصعب صبح']) await expect(page.getByLabel('مسؤول الدفع')).toContainText(name);
 await expect(page.getByRole('button',{name:'حفظ الحركة'})).toBeDisabled();
 await page.getByLabel('مسؤول الدفع').selectOption({label:'أبو كريم الشرفا خدمات'});
 await page.getByLabel('البند',{exact:true}).selectOption({label:'حارس العمارة'});
 await page.getByLabel('المبلغ (₪)').fill('12.34');
 await page.getByLabel('ملاحظة داخلية').fill('QA transaction');
 await page.getByRole('button',{name:'حفظ الحركة'}).click();
 let row=page.getByRole('row').filter({hasText:'QA transaction'});
 await expect(row).toBeVisible();
 await row.getByRole('button',{name:'تعديل',exact:true}).click();
 await expect(page.getByLabel('المبلغ (₪)')).toHaveValue('12.34');
 await page.getByLabel('المبلغ (₪)').fill('25.50');
 await page.getByLabel('التاريخ',{exact:true}).fill('2026-02-01');
 await page.getByRole('button',{name:'− مصروف'}).click();
 await page.getByLabel('مسؤول الدفع').selectOption({label:'أبو آدم الحلاق'});
 await page.getByLabel('البند',{exact:true}).selectOption({label:'كهرباء'});
 await page.getByLabel('ملاحظة داخلية').fill('QA edited transaction');
 await page.getByRole('button',{name:'حفظ التعديل'}).click();
 await expect(page.getByRole('row').filter({hasText:'QA edited transaction'})).toContainText('25.5');
 await expect(page.getByRole('row').filter({hasText:'QA edited transaction'})).toContainText('01/02/2026');
 row=page.getByRole('row').filter({hasText:'QA edited transaction'});
 await expect(row).toContainText('أبو آدم الحلاق');
 await row.getByRole('button',{name:'إلغاء',exact:true}).click();
 await row.getByPlaceholder('سبب الإلغاء').fill('QA cancellation');
 await row.getByRole('button',{name:'تأكيد'}).click();
 await expect(row.getByText(/ملغاة/)).toBeVisible();
 await page.setViewportSize({width:1366,height:900});
 for(const route of ['/admin','/admin/transactions','/admin/settings']){
  await page.goto(route);
  await expect(page.getByRole('heading',{level:2}).first()).toBeVisible();
  const report=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  expect(report.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)})),route).toEqual([]);
 }
 for(const width of [320,375,430,768,1024,1366,1920]){
  await page.setViewportSize({width,height:900});
  for(const route of ['/admin','/admin/transactions','/admin/settings']){
   await page.goto(route);
   await expect(page.getByRole('heading',{level:2}).first()).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),route+' width '+width).toBeTruthy();
  }
 }
});
