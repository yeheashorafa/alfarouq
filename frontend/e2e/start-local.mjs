import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
const dir=mkdtempSync(join(tmpdir(),'alfarouq-e2e-'));
const env={...process.env,DATA_DIR:dir,PORT:'4401',COOKIE_SECURE:'false',JWT_SECRET:randomBytes(32).toString('hex'),ADMIN_USERNAME:'qa_admin',ADMIN_NAME:'QA Admin',ADMIN_PASSWORD:process.env.QA_ADMIN_PASSWORD,APP_ORIGINS:'http://localhost:3000'};
if(!env.ADMIN_PASSWORD) throw new Error('QA_ADMIN_PASSWORD required');
const backend=spawn(process.execPath,['src/server.js'],{cwd:'../backend',env,stdio:'inherit'});
const frontend=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','-p','3000'],{env:{...process.env,API_URL:'http://127.0.0.1:4401'},stdio:'inherit'});
let closing=false;
function stop(code=0){if(closing)return;closing=true;backend.kill();frontend.kill();setTimeout(()=>{rmSync(dir,{recursive:true,force:true});process.exit(code);},1000);}
process.on('SIGTERM',()=>stop());process.on('SIGINT',()=>stop());backend.on('exit',()=>stop(1));frontend.on('exit',()=>stop(1));
