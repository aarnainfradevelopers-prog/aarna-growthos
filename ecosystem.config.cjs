// PM2 process file (VPS deployments):  npm install && pm2 start ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: 'aarna',
      script: 'server.js', // starts the Next.js app (builds it first if .next/ is missing)
      cwd: __dirname,
      instances: 2, // sessions and rate limits live in the database, so multiple instances are safe
      exec_mode: 'cluster',
      max_memory_restart: '600M',
      env: { NODE_ENV: 'production', PORT: 3000, HOST: '127.0.0.1' },
      out_file: './storage/logs/out.log',
      error_file: './storage/logs/error.log',
      time: true,
    },
    {
      name: 'aarna-cron',
      script: 'dist-server/bin/cron.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '*/15 * * * *',
      autorestart: false,
    },
  ],
};
