const fs = require('fs');
const path = require('path');
const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { createServices } = require('./services');

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = openDb(config.dbPath);
console.log(`Database: ${config.dbPath}`);

// Loading the data file at startup comes with the services (stage 4).
createApp(createServices(db)).listen(config.port, () => console.log(`Listening on http://localhost:${config.port}`));
