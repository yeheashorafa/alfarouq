module.exports = {
  apps: [
    { name: 'alfarouq-api', cwd: './backend', script: 'src/server.js', node_args: '--env-file=.env', max_restarts: 10 },
    { name: 'alfarouq-web', cwd: './frontend', script: 'node_modules/next/dist/bin/next', args: 'start -p 3000', env: { NODE_ENV: 'production' }, max_restarts: 10 },
  ],
};
