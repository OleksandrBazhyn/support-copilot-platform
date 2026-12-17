import { DataSource } from 'typeorm';
import { entities } from './entities.js';
import { migrations } from './migrations.js';

// used only by the TypeORM CLI, which runs without Nest and its DI
const database = process.env.DB_PATH;
if (!database) {
  throw new Error('DB_PATH is not set');
}

export default new DataSource({
  type: 'better-sqlite3',
  database,
  entities,
  migrations,
});
