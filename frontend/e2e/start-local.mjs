import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createTestDatabase}=require('../../backend/test/mysql-test-env.cjs');
if(!process.env.QA_ADMIN_PASSWORD) throw new Error('QA_ADMIN_PASSWORD required');
const isolated=await createTestDatabase();
const env={...process.env,...isolated.env,PORT:'4401',COOKIE_SECURE:'false',JWT_SECRET:randomBytes(32).toString('hex'),ADMIN_USERNAME:'qa_admin',ADMIN_NAME:'QA Admin',ADMIN_PASSWORD:process.env.QA_ADMIN_PASSWORD,APP_ORIGINS:'http://localhost:3000'};
const backend=spawn(process.execPath,['src/server.js'],{cwd:'../backend',env,stdio:'inherit'});
const frontend=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','-H','127.0.0.1','-p','3000'],{env:{...process.env,API_URL:'http://127.0.0.1:4401'},stdio:'inherit'});
let closing=false;
async function stop(code=0){
 if(closing)return;closing=true;
 for(const child of [backend,frontend]) if(child.exitCode===null) child.kill();
 await Promise.all([backend,frontend].map(child=>new Promise(resolve=>{if(child.exitCode!==null||child.signalCode!==null)return resolve();child.once('exit',resolve);setTimeout(()=>{child.kill('SIGKILL');resolve();},10000).unref();})));
 try{await isolated.cleanup();}catch{code=1;}
 process.exit(code);
}
process.on('SIGTERM',()=>stop());process.on('SIGINT',()=>stop());backend.on('exit',()=>stop(1));frontend.on('exit',()=>stop(1));backend.on('error',()=>stop(1));frontend.on('error',()=>stop(1));
