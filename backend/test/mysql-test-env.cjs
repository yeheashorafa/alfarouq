// Tests must create their own disposable local database, never use DB_* from production.
const mysql = require('mysql2/promise');
const crypto = require('node:crypto');
async function createTestDatabase() {
  const host = process.env.TEST_DB_HOST || '127.0.0.1';
  const port = Number(process.env.TEST_DB_PORT || 3306);
  const user = process.env.TEST_DB_USER;
  const password = process.env.TEST_DB_PASSWORD;
  if (!['127.0.0.1','localhost','::1'].includes(host) || !user || !password || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Set TEST_DB_HOST (loopback only), TEST_DB_PORT, TEST_DB_USER and TEST_DB_PASSWORD for a disposable local MySQL instance');
  }
  const database = 'alfarouq_test_' + crypto.randomBytes(10).toString('hex');
  const options = {host,port,user,password,connectTimeout:10000,multipleStatements:false,allowPublicKeyRetrieval:true};
  const connection = await mysql.createConnection(options);
  try { await connection.query('CREATE DATABASE `' + database + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'); }
  finally { await connection.end(); }
  return {
    env:{DB_HOST:host,DB_PORT:String(port),DB_USER:user,DB_PASSWORD:password,DB_NAME:database,DB_SSL:'false',DB_SSL_CA:'',DB_CONNECTION_LIMIT:'3',DB_LOCAL_TEST_AUTH:'true',NODE_ENV:'test'},
    async cleanup() {
      const connection = await mysql.createConnection(options);
      try { await connection.query('DROP DATABASE IF EXISTS `' + database + '`'); }
      finally { await connection.end(); }
    }
  };
}
module.exports = {createTestDatabase};
