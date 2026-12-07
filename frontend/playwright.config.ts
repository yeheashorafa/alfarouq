import { defineConfig } from '@playwright/test';
export default defineConfig({
 testDir:'./e2e', workers:1, fullyParallel:false, retries:0,
 use:{baseURL:'http://localhost:3000',trace:'retain-on-failure'},
 webServer:{
 command:'node e2e/start-local.mjs',url:'http://localhost:3000/admin/login',timeout:180000,reuseExistingServer:false
 },
 reporter:[['list'],['html',{open:'never'}]]
});
