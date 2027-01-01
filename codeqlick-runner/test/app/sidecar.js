// Another process of the same group: it must get the signal too (TINI_KILL_PROCESS_GROUP).
process.on('SIGTERM', () => {
  console.log('SIGTERM sidecar');
  process.exit(0);
});
setInterval(() => {}, 1000);
