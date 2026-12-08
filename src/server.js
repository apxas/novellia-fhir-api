const fs = require('fs');
const path = require('path');
const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = openDb(config.dbPath);
console.log(`Database: ${config.dbPath}`);

// Loading the data file and wiring the services comes in later stages.
createApp({}).listen(config.port, () => console.log(`Listening on http://localhost:${config.port}`));
