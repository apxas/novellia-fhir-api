const fs = require('fs');
const path = require('path');
const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { createServices } = require('./services');

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = openDb(config.dbPath);
console.log(`Database: ${config.dbPath}`);

const services = createServices(db);

// Load the data file on every start. Lines already loaded are skipped, so restarts are harmless.
if (fs.existsSync(config.dataFile)) {
  const { counts } = services.ingest.loadFile(config.dataFile);
  console.log(`Loaded ${path.basename(config.dataFile)}:`, JSON.stringify(counts));
} else {
  console.warn(`Data file not found: ${config.dataFile} (set DATA_FILE to point at one)`);
}

// Express 5 calls this with an error if the server could not start listening (e.g. the port is taken).
createApp(services).listen(config.port, (err) => {
  if (err) {
    const why = err.code === 'EADDRINUSE'
      ? `port ${config.port} is already in use by another program. Stop it, or pick another port: PORT=3001 npm start`
      : err.message;
    console.error(`Could not start: ${why}`);
    process.exit(1);
  }
  console.log(`Listening on http://localhost:${config.port}`);
});
