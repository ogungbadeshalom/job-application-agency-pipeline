module.exports = {
  apps: [{
    name: 'job-bidder',
    script: '/root/job-agency/node_modules/next/dist/bin/next',
    cwd: '/root/job-agency',
    exec_mode: 'fork_mode',
    instances: 1,
    max_memory_restart: '1G',
    env: {
      NODE_ENV: 'production',
      PORT: '3000',
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      NODE_PATH: '/root/.hermes/node/.npm-global/lib/node_modules'
    },
    args: 'start -p 3000',
    error_file: '/root/.pm2/logs/job-bidder-error.log',
    out_file: '/root/.pm2/logs/job-bidder-out.log',
    merge_logs: true
  }]
};
