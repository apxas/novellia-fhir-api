const path = require('path');

const root = path.join(__dirname, '..');

module.exports = {
  port: Number(process.env.PORT) || 3000,
  // JSONL file of FHIR resources, one per line.
  dataFile: process.env.DATA_FILE || path.join(root, 'backend-takehome-fhir-resources.txt'),
  // SQLite database file. Use ":memory:" for a throwaway database.
  dbPath: process.env.DB_PATH || path.join(root, 'data', 'novellia.db'),
};
