import fs from 'node:fs';
import {resolveDatabasePath,verifiedBackup,migrate,SCHEMA_VERSION} from '../db-migrations.mjs';
const databasePath = resolveDatabasePath();
if(fs.existsSync(databasePath)) console.log('Verified backup:', await verifiedBackup());
migrate();
console.log(`Database schema verified at version ${SCHEMA_VERSION}: ${databasePath}`);
