const fs = require('node:fs');
const path = require('node:path');
const interpreter = path.join(__dirname, 'runtime/bin/node');

module.exports = {
  apps: [
    {
      name: 'website-builder',
      script: 'dist/index.js',
      cwd: __dirname,
      // PM2 clusters inherit the daemon's Node. A staged renderer needs its own interpreter.
      ...(fs.existsSync(interpreter) ? { interpreter, exec_mode: 'fork' } : {}),
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        PORT: 7777,
        DB_POOL_MAX: '30',
      },
    },
  ],
};
